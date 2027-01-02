/**
 * Audio Storage Module
 *
 * Unified storage manager for audio files supporting:
 * - Look-ahead cache (auto-managed, ephemeral, stored in cache directory)
 * - Future: Full music downloads (user-initiated, permanent, stored in documents)
 *
 * getLocalPath() checks permanent storage first, then cache.
 */

import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { EventEmitter } from "eventemitter3";
import { Directory, File, Paths } from "expo-file-system";
import type { EventSubscription } from "expo-modules-core";
import { Platform } from "react-native";
import {
  AUDIO_STORAGE_INDEX_KEY,
  AUDIO_STORAGE_SONG_KEY_PREFIX,
} from "@/constants/Music";
import type {
  DownloadCompleteEvent as BGDownloadCompleteEvent,
  DownloadErrorEvent as BGDownloadErrorEvent,
  DownloadProgressEvent as BGDownloadProgressEvent,
} from "@/modules";
import { BackgroundDownloader } from "@/modules";
import { appDirectoryRebaser, safeNamePart } from "@/providers/Downloads/utils";
import { toFileUrl } from "@/utils/audio/trackSource";
import { storage } from "@/utils/mmkv";
import type {
  AudioStorageIndex,
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadOptions,
  DownloadProgressEvent,
  SongDownload,
  StoredTrackInfo,
  StoredTrackKind,
  TrackChangedEvent,
  TrackRemovedEvent,
} from "./types";

interface ActiveDownload {
  itemId: string;
  permanent: boolean;
  kind: StoredTrackKind;
}

/** A song unless stored as a part of an audiobook. */
const isSong = (track: StoredTrackInfo) => track.kind !== "audiobook";

// Directory names
const AUDIO_CACHE_DIR = "streamyfin-audio-cache";
const AUDIO_PERMANENT_DIR = "streamyfin-audio";

// Default limits
const DEFAULT_MAX_CACHE_TRACKS = 10;
const DEFAULT_MAX_CACHE_SIZE_BYTES = 500 * 1024 * 1024; // 500MB

// Configurable limits (can be updated at runtime)
let configuredMaxCacheSizeBytes = DEFAULT_MAX_CACHE_SIZE_BYTES;

// Event emitter for notifying about download completion
class AudioStorageEventEmitter extends EventEmitter<{
  complete: (event: DownloadCompleteEvent) => void;
  error: (event: DownloadErrorEvent) => void;
  /** A user download moving on; the look-ahead cache reports none. */
  progress: (event: DownloadProgressEvent) => void;
  /** A stored track gone, whatever removed it: its path leads nowhere now. */
  removed: (event: TrackRemovedEvent) => void;
  /**
   * A download that began or ended, whichever way, or a stored track gone. Told once the
   * questions below (`isPermanentDownloading` and the others) have their new answer.
   */
  changed: (event: TrackChangedEvent) => void;
}> {}

export const audioStorageEvents = new AudioStorageEventEmitter();

// Counts the changes, for the screens that read a whole list.
let storageRevision = 0;
export const getAudioStorageRevision = () => storageRevision;

function tellChanged(itemId: string): void {
  storageRevision += 1;
  audioStorageEvents.emit("changed", { itemId });
}

function tellRemoved(itemId: string): void {
  audioStorageEvents.emit("removed", { itemId });
  tellChanged(itemId);
}

// Track active downloads: taskId -> { itemId, permanent, kind }
const activeDownloads = new Map<number, ActiveDownload>();

// Track items being downloaded by itemId for quick lookup
const downloadingItems = new Set<string>();

// Track permanent downloads separately for UI indicator
const permanentDownloadingItems = new Set<string>();

// How far each user download got, 0 to 1: a screen opened meanwhile has heard no event yet.
const downloadProgress = new Map<string, number>();

// Those waiting for a download to end (whenDownloaded), by item.
const downloadWaits = new Map<string, Array<() => void>>();

/** However the download ended, cancelled or never started included: nobody waits for it any more. */
function endDownload(itemId: string): void {
  downloadingItems.delete(itemId);
  permanentDownloadingItems.delete(itemId);
  downloadProgress.delete(itemId);
  // Failed or cancelled: the song is no download any more.
  if (!getStorageIndex().tracks[itemId]?.permanent) forgetSong(itemId);
  const waits = downloadWaits.get(itemId) ?? [];
  downloadWaits.delete(itemId);
  for (const settle of waits) settle();
  tellChanged(itemId);
}

// The songs read or written since launch; null for one nothing is known of.
const songs = new Map<string, BaseItemDto | null>();

const songKey = (itemId: string) => `${AUDIO_STORAGE_SONG_KEY_PREFIX}${itemId}`;

function rememberSong(itemId: string, song: BaseItemDto): void {
  songs.set(itemId, song);
  try {
    storage.set(songKey(itemId), JSON.stringify(song));
  } catch {
    // Listed until the app closes, and asked of the server again after that.
  }
}

function forgetSong(itemId: string): void {
  songs.delete(itemId);
  try {
    storage.remove(songKey(itemId));
  } catch {
    // Read by the index only, which has no such track.
  }
}

function songOf(itemId: string): BaseItemDto | null {
  const known = songs.get(itemId);
  if (known !== undefined) return known;
  let song: BaseItemDto | null = null;
  try {
    const stored: unknown = JSON.parse(
      storage.getString(songKey(itemId)) ?? "null",
    );
    // Keyed by its id: a damaged one is asked of the server again.
    if (isRecord(stored) && stored.Id === itemId) song = stored;
  } catch {
    // As if nothing was kept.
  }
  songs.set(itemId, song);
  return song;
}

// Starts waiting for their task id from native, by item; settles either way.
const pendingStarts = new Map<string, Promise<void>>();

// User downloads under way, by item, until their download has started.
const permanentRequests = new Map<string, Promise<boolean>>();

// Cached index (loaded from storage on init)
let storageIndex: AudioStorageIndex | null = null;

// Directories (initialized on first use)
let cacheDir: Directory | null = null;
let permanentDir: Directory | null = null;

// Event listener subscriptions (for cleanup)
let _completeSubscription: EventSubscription | null = null;
let _errorSubscription: EventSubscription | null = null;
let _progressSubscription: EventSubscription | null = null;
let listenersSetup = false;

/**
 * Points every stored track at the directory it is in now. The index keeps each path whole, and
 * an iOS app update can move the app's container, which left downloaded music unplayable and
 * its files on disk (#2252). Android's files directory never moves, so nothing changes there.
 * Mutates and returns the index.
 */
function withCurrentContainerPaths(
  index: AudioStorageIndex,
): AudioStorageIndex {
  if (Platform.OS !== "ios") return index;
  const documents = Paths.document.uri;
  // Downloads live in Documents and the look-ahead cache in Library/Caches. A path is only
  // rebased onto the directory it was in, so trying both is safe.
  const rebasers = [documents, Paths.cache.uri].map((directory) =>
    appDirectoryRebaser(directory, documents),
  );
  for (const track of Object.values(index.tracks)) {
    for (const rebase of rebasers) {
      track.localPath = rebase(track.localPath);
    }
  }
  return index;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object";

// Every reader opens a track by its path.
const hasPath = (track: unknown): track is StoredTrackInfo =>
  isRecord(track) && typeof track.localPath === "string";

// A size is a count of bytes: anything else, negative included, counts as 0.
const sizeOrZero = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * The index as stored, without the entries that are not tracks and with the numbers an older or
 * damaged one lacks, so every walk over it below can rely on them, as the downloads database
 * does with its own sections. A size that is not a number counts as 0 rather than turning the
 * totals into NaN, and the totals are summed again from the tracks kept: the stored ones can
 * count dropped entries, and eviction compares the cache total with the limit.
 */
function toStorageIndex(stored: Record<string, unknown>): AudioStorageIndex {
  const tracks: Record<string, StoredTrackInfo> = {};
  for (const [itemId, track] of Object.entries(
    isRecord(stored.tracks) ? stored.tracks : {},
  )) {
    if (hasPath(track)) {
      // Keyed by the index key: deleting goes by the entry's own id, which an
      // older or damaged entry can lack or get wrong.
      tracks[itemId] = { ...track, itemId, size: sizeOrZero(track.size) };
    }
  }
  let totalCacheSize = 0;
  let totalPermanentSize = 0;
  for (const track of Object.values(tracks)) {
    if (track.permanent) totalPermanentSize += track.size;
    else totalCacheSize += track.size;
  }
  return { ...stored, tracks, totalCacheSize, totalPermanentSize };
}

/**
 * Get the storage index from MMKV
 */
function getStorageIndex(): AudioStorageIndex {
  if (storageIndex) {
    return storageIndex;
  }

  let stored: unknown;
  try {
    const data = storage.getString(AUDIO_STORAGE_INDEX_KEY);
    if (data) {
      stored = JSON.parse(data);
    }
  } catch {
    // Ignore parse errors
  }

  if (!isRecord(stored)) {
    storageIndex = {
      tracks: {},
      totalCacheSize: 0,
      totalPermanentSize: 0,
    };
    return storageIndex;
  }

  storageIndex = toStorageIndex(stored);
  try {
    withCurrentContainerPaths(storageIndex);
  } catch {
    // The paths stay as stored. An empty index here would be saved over every track by the
    // next write.
  }
  return storageIndex;
}

/**
 * Save the storage index to MMKV
 */
function saveStorageIndex(): void {
  if (storageIndex) {
    try {
      storage.set(AUDIO_STORAGE_INDEX_KEY, JSON.stringify(storageIndex));
    } catch {
      // Ignore save errors
    }
  }
}

/**
 * Ensure directories exist
 */
async function ensureDirectories(): Promise<void> {
  try {
    if (!cacheDir) {
      cacheDir = new Directory(Paths.cache, AUDIO_CACHE_DIR);
      if (!cacheDir.exists) {
        await cacheDir.create();
      }
    }

    if (!permanentDir) {
      permanentDir = new Directory(Paths.document, AUDIO_PERMANENT_DIR);
      if (!permanentDir.exists) {
        await permanentDir.create();
      }
    }
  } catch (error) {
    console.warn("[AudioStorage] Failed to create directories:", error);
  }
}

/**
 * Set the maximum cache size in megabytes
 * Call this when settings change
 */
export function setMaxCacheSizeMB(sizeMB: number): void {
  configuredMaxCacheSizeBytes = sizeMB * 1024 * 1024;
  console.log(
    `[AudioStorage] Max cache size set to ${sizeMB}MB (${configuredMaxCacheSizeBytes} bytes)`,
  );
}

/**
 * Initialize audio storage - call this on app startup
 */
export async function initAudioStorage(): Promise<void> {
  console.log("[AudioStorage] Initializing...");
  try {
    await ensureDirectories();
    getStorageIndex();
    setupEventListeners();
    console.log("[AudioStorage] Initialization complete");
  } catch (error) {
    console.warn("[AudioStorage] Initialization error:", error);
  }
}

/**
 * Set up BackgroundDownloader event listeners
 * Safe to call multiple times - will only set up once
 */
function setupEventListeners(): void {
  // Prevent duplicate listeners
  if (listenersSetup) return;
  listenersSetup = true;

  try {
    console.log("[AudioStorage] Setting up event listeners...");

    _completeSubscription = BackgroundDownloader.addCompleteListener(
      (event: BGDownloadCompleteEvent) => {
        console.log(
          `[AudioStorage] Complete event received: taskId=${event.taskId}, activeDownloads=${JSON.stringify([...activeDownloads.entries()])}`,
        );
        const downloadInfo = activeDownloads.get(event.taskId);
        if (!downloadInfo) {
          console.log(
            `[AudioStorage] Ignoring complete event for unknown taskId: ${event.taskId}`,
          );
          return; // Not an audio download
        }

        handleDownloadComplete(event, downloadInfo);
      },
    );

    _errorSubscription = BackgroundDownloader.addErrorListener(
      (event: BGDownloadErrorEvent) => {
        console.log(
          `[AudioStorage] Error event received: taskId=${event.taskId}, error=${event.error}`,
        );
        const downloadInfo = activeDownloads.get(event.taskId);
        if (!downloadInfo) return; // Not an audio download

        handleDownloadError(event, downloadInfo);
      },
    );

    // Audiobook parts run to hundreds of megabytes: their download shows how
    // far it got. Only user downloads, the cache works unseen.
    _progressSubscription = BackgroundDownloader.addProgressListener(
      (event: BGDownloadProgressEvent) => {
        const downloadInfo = activeDownloads.get(event.taskId);
        if (!downloadInfo?.permanent) return;
        downloadProgress.set(downloadInfo.itemId, event.progress);
        audioStorageEvents.emit("progress", {
          itemId: downloadInfo.itemId,
          progress: event.progress,
          bytesWritten: event.bytesWritten,
          totalBytes: event.totalBytes,
        });
      },
    );

    console.log("[AudioStorage] Event listeners set up successfully");
  } catch (error) {
    console.warn("[AudioStorage] Failed to setup event listeners:", error);
    listenersSetup = false;
  }
}

/**
 * Handle download completion
 */
async function handleDownloadComplete(
  event: BGDownloadCompleteEvent,
  downloadInfo: ActiveDownload,
): Promise<void> {
  const { itemId, permanent, kind } = downloadInfo;

  try {
    const file = new File(toFileUrl(event.filePath));
    const fileInfo = file.info();
    const size = fileInfo.size || 0;

    const index = getStorageIndex();

    // Add to index
    const trackInfo: StoredTrackInfo = {
      itemId,
      localPath: event.filePath,
      size,
      storedAt: Date.now(),
      permanent,
      ...(kind === "audiobook" ? { kind } : {}),
    };

    index.tracks[itemId] = trackInfo;

    if (permanent) {
      index.totalPermanentSize += size;
    } else {
      index.totalCacheSize += size;
    }

    saveStorageIndex();

    console.log(
      `[AudioStorage] Downloaded ${itemId} (${(size / 1024 / 1024).toFixed(1)}MB, permanent=${permanent})`,
    );

    // Emit completion event
    audioStorageEvents.emit("complete", {
      itemId,
      localPath: event.filePath,
      permanent,
    });

    // Clean up tracking
    activeDownloads.delete(event.taskId);
    endDownload(itemId);

    // Evict old cache if needed (only for cache downloads)
    if (!permanent) {
      evictCacheIfNeeded().catch(() => {
        // Ignore eviction errors
      });
    }
  } catch (error) {
    console.error(`[AudioStorage] Error handling download complete:`, error);
    activeDownloads.delete(event.taskId);
    endDownload(itemId);
    audioStorageEvents.emit("error", {
      itemId,
      error: String(error),
      permanent: downloadInfo.permanent,
      kind: downloadInfo.kind,
    });
  }
}

/**
 * Handle download error
 */
function handleDownloadError(
  event: BGDownloadErrorEvent,
  downloadInfo: ActiveDownload,
): void {
  const { itemId } = downloadInfo;

  console.error(`[AudioStorage] Download failed for ${itemId}:`, event.error);

  audioStorageEvents.emit("error", {
    itemId,
    error: event.error,
    permanent: downloadInfo.permanent,
    kind: downloadInfo.kind,
  });

  activeDownloads.delete(event.taskId);
  endDownload(itemId);
}

/**
 * Get the local file path for a track if it exists
 * Checks permanent storage first, then cache
 * Returns the path WITH file:// prefix, as the audio engine opens it
 */
export function getLocalPath(itemId: string | undefined): string | null {
  if (!itemId) return null;

  try {
    const index = getStorageIndex();
    const info = index.tracks[itemId];

    if (info) {
      // Verify file still exists (File constructor needs file:// URI)
      try {
        const fileUri = toFileUrl(info.localPath);
        const file = new File(fileUri);
        if (file.exists) {
          // The engine opens a local file by its file:// URI
          return fileUri;
        }
      } catch {
        // File doesn't exist, remove from index
        if (info.permanent) {
          index.totalPermanentSize -= info.size;
        } else {
          index.totalCacheSize -= info.size;
        }
        delete index.tracks[itemId];
        saveStorageIndex();
      }
    }
  } catch {
    // Ignore errors
  }

  return null;
}

/** The bytes of the copy on the device; undefined without one, or when its size was never read. */
export const getStoredSize = (itemId: string | undefined): number | undefined =>
  (itemId && getStorageIndex().tracks[itemId]?.size) || undefined;

/**
 * Check if a track is currently being downloaded (any type)
 */
export function isDownloading(itemId: string | undefined): boolean {
  if (!itemId) return false;
  return downloadingItems.has(itemId);
}

/** Resolves once the track is no longer on its way: stored, failed, cancelled, or never asked for. */
export function whenDownloaded(itemId: string): Promise<void> {
  if (!isDownloading(itemId)) return Promise.resolve();
  return new Promise((resolve) => {
    downloadWaits.set(itemId, [...(downloadWaits.get(itemId) ?? []), resolve]);
  });
}

/**
 * Check if a track is currently being permanently downloaded (user-initiated)
 * Use this for UI indicators - we don't want to show spinners for auto-caching
 */
export function isPermanentDownloading(itemId: string | undefined): boolean {
  if (!itemId) return false;
  return permanentDownloadingItems.has(itemId);
}

/** How far the user download of a track got, 0 to 1; 0 while the server has not answered. */
export function getDownloadProgress(itemId: string): number {
  return Math.min(Math.max(downloadProgress.get(itemId) ?? 0, 0), 1);
}

/** The songs the user downloaded and those on their way, as far as it is known what they are. */
export function getSongDownloads(): SongDownload[] {
  // A song downloaded again because its file went missing still has its old
  // record: it is on its way, not here.
  const stored = Object.values(getStorageIndex().tracks).filter(
    (track) =>
      track.permanent &&
      isSong(track) &&
      !permanentDownloadingItems.has(track.itemId),
  );
  const downloads = stored.flatMap(({ itemId, size, storedAt }) => {
    const song = songOf(itemId);
    return song ? [{ song, isDownloading: false, size, storedAt }] : [];
  });
  for (const itemId of permanentDownloadingItems) {
    // A part of an audiobook is kept with its book, not as a song: it has none.
    const song = songOf(itemId);
    if (song)
      downloads.push({ song, isDownloading: true, size: 0, storedAt: 0 });
  }
  return downloads;
}

/** The songs downloaded before the app kept what they are. */
export function getUnknownSongDownloads(): string[] {
  return Object.values(getStorageIndex().tracks)
    .filter((track) => track.permanent && isSong(track))
    .map((track) => track.itemId)
    .filter((itemId) => !songOf(itemId));
}

/** Keeps what the server says of songs already downloaded. */
export function rememberSongDownloads(items: BaseItemDto[]): void {
  for (const song of items) {
    if (!song.Id || !getStorageIndex().tracks[song.Id]?.permanent) continue;
    rememberSong(song.Id, song);
    tellChanged(song.Id);
  }
}

/**
 * Check if a track is permanently downloaded (not just cached)
 */
export function isPermanentlyDownloaded(itemId: string | undefined): boolean {
  if (!itemId) return false;

  try {
    const index = getStorageIndex();
    const info = index.tracks[itemId];

    if (info?.permanent) {
      // Verify file still exists
      try {
        const fileUri = toFileUrl(info.localPath);
        const file = new File(fileUri);
        if (file.exists) {
          return true;
        }
      } catch {
        // File doesn't exist
      }
    }
  } catch {
    // Ignore errors
  }

  return false;
}

/**
 * Check if a track is cached (not permanently downloaded)
 */
export function isCached(itemId: string | undefined): boolean {
  if (!itemId) return false;

  try {
    const index = getStorageIndex();
    const info = index.tracks[itemId];

    if (info && !info.permanent) {
      // Verify file still exists
      try {
        const fileUri = toFileUrl(info.localPath);
        const file = new File(fileUri);
        if (file.exists) {
          return true;
        }
        // File doesn't exist - clean up stale index entry
        console.log(
          `[AudioStorage] Cleaning up stale cache entry: ${itemId} (file missing)`,
        );
        index.totalCacheSize -= info.size;
        delete index.tracks[itemId];
        saveStorageIndex();
      } catch {
        // File check failed - clean up stale index entry
        index.totalCacheSize -= info.size;
        delete index.tracks[itemId];
        saveStorageIndex();
      }
    }
  } catch {
    // Ignore errors
  }

  return false;
}

/**
 * Download a track to storage
 * @param itemId - Jellyfin item ID
 * @param url - Stream URL to download from
 * @param options - Download options (permanent: true for user downloads, false for cache)
 * @returns false when the download could not be started; true also for a track
 *   that is here already or on its way
 */
export function downloadTrack(
  itemId: string,
  url: string,
  options: DownloadOptions = { permanent: false },
): Promise<boolean> {
  if (!options.permanent) return startTrackDownload(itemId, url, options);
  // A second user download of the item joins the first.
  const running = permanentRequests.get(itemId);
  if (running) return running;
  const request = startTrackDownload(itemId, url, options).finally(() => {
    permanentRequests.delete(itemId);
  });
  permanentRequests.set(itemId, request);
  return request;
}

async function startTrackDownload(
  itemId: string,
  url: string,
  options: DownloadOptions,
): Promise<boolean> {
  const { permanent, kind = "song" } = options;

  // Skip if already downloading, unless a user download asks for an item the
  // look-ahead cache is fetching: that download would end in the cache only.
  if (isDownloading(itemId)) {
    if (!permanent || isPermanentDownloading(itemId)) return true;
    // Its task id comes with the native answer: a cancel before finds none.
    await pendingStarts.get(itemId);
    cancelDownload(itemId);
  }

  // Skip if already permanently downloaded
  if (isPermanentlyDownloaded(itemId)) {
    return true;
  }

  // If requesting permanent download and file is only cached, delete cached version first
  if (permanent && isCached(itemId)) {
    console.log(
      `[AudioStorage] Upgrading cached track to permanent: ${itemId}`,
    );
    await deleteTrack(itemId);
  }

  // Skip if already cached and not requesting permanent
  if (!permanent && getLocalPath(itemId)) {
    return true;
  }

  // Ensure listeners are set up
  setupEventListeners();

  await ensureDirectories();

  const targetDir = permanent ? permanentDir : cacheDir;

  if (!targetDir) {
    console.warn("[AudioStorage] Target directory not initialized");
    return false;
  }

  // Use the actual container format as extension, fallback to m4a. The id and the container are
  // the server's to choose and native replaces whatever is at the path it is handed, so neither
  // goes into the name as it came.
  const extension = safeNamePart(options.container?.toLowerCase() || "m4a");
  const filename = `${safeNamePart(itemId)}.${extension}`;
  const destinationPath =
    `${targetDir.uri.replace(/\/$/, "")}/${filename}`.replace("file://", "");

  console.log(
    `[AudioStorage] Starting download: ${itemId} (permanent=${permanent})`,
  );

  try {
    downloadingItems.add(itemId);
    if (permanent) {
      permanentDownloadingItems.add(itemId);
      if (options.song) rememberSong(itemId, options.song);
    }
    tellChanged(itemId);
    const start = BackgroundDownloader.startDownload(
      url,
      destinationPath,
      undefined,
      options.headers,
      permanent,
    );
    pendingStarts.set(
      itemId,
      start.then(
        () => {},
        () => {},
      ),
    );
    const taskId = await start;
    pendingStarts.delete(itemId);
    activeDownloads.set(taskId, { itemId, permanent, kind });
    console.log(
      `[AudioStorage] Download started with taskId=${taskId}, tracking ${activeDownloads.size} downloads`,
    );
    return true;
  } catch (error) {
    console.error(`[AudioStorage] Failed to start download:`, error);
    pendingStarts.delete(itemId);
    endDownload(itemId);
    return false;
  }
}

/**
 * Cancel a download in progress
 */
export function cancelDownload(itemId: string): void {
  for (const [taskId, info] of activeDownloads.entries()) {
    if (info.itemId === itemId) {
      try {
        BackgroundDownloader.cancelDownload(taskId);
      } catch {
        // Ignore cancel errors
      }
      activeDownloads.delete(taskId);
      endDownload(itemId);
      console.log(`[AudioStorage] Cancelled download: ${itemId}`);
      break;
    }
  }
}

/**
 * Delete a stored track
 */
export async function deleteTrack(itemId: string): Promise<void> {
  const index = getStorageIndex();
  const info = index.tracks[itemId];

  if (!info) return;

  try {
    const file = new File(toFileUrl(info.localPath));
    if (file.exists) {
      await file.delete();
    }
  } catch (error) {
    console.warn(`[AudioStorage] Failed to delete file:`, error);
  }

  if (info.permanent) {
    index.totalPermanentSize -= info.size;
  } else {
    index.totalCacheSize -= info.size;
  }
  delete index.tracks[itemId];
  saveStorageIndex();
  forgetSong(itemId);

  console.log(`[AudioStorage] Deleted track: ${itemId}`);
  tellRemoved(itemId);
}

/**
 * Evict old cache entries if limits are exceeded
 */
async function evictCacheIfNeeded(
  maxTracks: number = DEFAULT_MAX_CACHE_TRACKS,
  maxSizeBytes: number = configuredMaxCacheSizeBytes,
): Promise<void> {
  const index = getStorageIndex();

  // Get all cache entries sorted by storedAt (oldest first)
  const cacheEntries = Object.values(index.tracks)
    .filter((t) => !t.permanent)
    .sort((a, b) => a.storedAt - b.storedAt);

  // Evict if over track limit or size limit
  while (
    cacheEntries.length > maxTracks ||
    index.totalCacheSize > maxSizeBytes
  ) {
    const oldest = cacheEntries.shift();
    if (!oldest) break;

    console.log(
      `[AudioStorage] Evicting cache entry: ${oldest.itemId} (${(oldest.size / 1024 / 1024).toFixed(1)}MB)`,
    );

    try {
      const file = new File(toFileUrl(oldest.localPath));
      if (file.exists) {
        await file.delete();
      }
    } catch {
      // Ignore deletion errors
    }

    index.totalCacheSize -= oldest.size;
    delete index.tracks[oldest.itemId];
    tellRemoved(oldest.itemId);
  }

  saveStorageIndex();
}

/**
 * Clear all cached tracks (keeps permanent downloads)
 */
export async function clearCache(): Promise<void> {
  const index = getStorageIndex();

  const cacheEntries = Object.values(index.tracks).filter((t) => !t.permanent);

  for (const entry of cacheEntries) {
    try {
      const file = new File(toFileUrl(entry.localPath));
      if (file.exists) {
        await file.delete();
      }
    } catch {
      // Ignore deletion errors
    }
    delete index.tracks[entry.itemId];
  }

  index.totalCacheSize = 0;
  saveStorageIndex();

  console.log(`[AudioStorage] Cache cleared`);
  for (const { itemId } of cacheEntries) tellRemoved(itemId);
}

/**
 * Clear the downloaded songs (keeps the cache, and the audiobooks, which are
 * deleted book by book from their own pages)
 */
export async function clearPermanentDownloads(): Promise<void> {
  const index = getStorageIndex();

  const permanentEntries = Object.values(index.tracks).filter(
    (t) => t.permanent && isSong(t),
  );

  for (const entry of permanentEntries) {
    try {
      const fileUri = toFileUrl(entry.localPath);
      const file = new File(fileUri);
      if (file.exists) {
        await file.delete();
      }
    } catch {
      // Ignore deletion errors
    }
    delete index.tracks[entry.itemId];
    index.totalPermanentSize -= entry.size;
    forgetSong(entry.itemId);
  }

  index.totalPermanentSize = Math.max(index.totalPermanentSize, 0);
  saveStorageIndex();

  console.log(`[AudioStorage] Permanent downloads cleared`);
  for (const { itemId } of permanentEntries) tellRemoved(itemId);
}

const isOnDisk = (track: StoredTrackInfo): boolean => {
  try {
    return new File(toFileUrl(track.localPath)).exists;
  } catch {
    return false;
  }
};

/**
 * The space every stored track takes: the songs and audiobooks downloaded for
 * good, and the look-ahead cache.
 */
export function getAudioStorageSize(): number {
  // Not the running totals: they count a track twice whose file went missing
  // and was downloaded again. The system can empty the cache without the index
  // hearing of it.
  return Object.values(getStorageIndex().tracks)
    .filter(isOnDisk)
    .reduce((total, track) => total + track.size, 0);
}

/**
 * Get storage statistics. The permanent figures are the downloaded songs, what
 * clearPermanentDownloads deletes.
 */
export function getStorageStats(): {
  cacheCount: number;
  cacheSize: number;
  permanentCount: number;
  permanentSize: number;
} {
  const index = getStorageIndex();
  const entries = Object.values(index.tracks);
  const songs = entries.filter((t) => t.permanent && isSong(t));

  return {
    cacheCount: entries.filter((t) => !t.permanent).length,
    cacheSize: index.totalCacheSize,
    permanentCount: songs.length,
    permanentSize: songs.reduce((sum, t) => sum + t.size, 0),
  };
}
