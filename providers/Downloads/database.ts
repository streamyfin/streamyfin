import { Platform } from "react-native";
import {
  DOWNLOAD_VIDEO_CARRIED_KEY,
  DOWNLOAD_VIDEO_SETTLED_KEY,
} from "@/constants/Downloads";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { removePendingDownloadOf } from "./pendingDownloads";
import {
  FILE_MISSING_ERROR,
  isFinished,
  mediaOf,
  placeOf,
  recordIdOf,
  toDownloadedItem,
  toRecord,
} from "./store/downloadedItem";
import { readLegacyDownloads } from "./store/legacy";
import { carryOverLegacyVideo } from "./store/migrateLegacy";
import {
  deleteRecord,
  deleteRequest,
  getRecord,
  getRequest,
  listRecords,
  putRecord,
  putRequest,
  storeVersion,
} from "./store/store";
import type { DownloadRecord } from "./store/types";
import type { DownloadedItem } from "./types";

let settled: Set<string> | null = null;
/** False while the storage has refused to save {@link settled} as it is now. */
let isSettledSaved = true;

/**
 * Titles deleted, or downloaded again, while the storage refuses the carry-over. What the previous
 * database says of them is out of date, so the run that finishes must leave them alone, even if
 * the app was closed in between.
 */
function settledBeforeCarryOver(): Set<string> {
  if (settled === null) {
    let ids: unknown;
    try {
      ids = JSON.parse(storage.getString(DOWNLOAD_VIDEO_SETTLED_KEY) ?? "[]");
    } catch (error) {
      writeErrorLog("Could not read the titles not to carry over", error);
    }
    settled = new Set(Array.isArray(ids) ? ids : []);
  }
  return settled;
}

function settleBeforeCarryOver(...itemIds: (string | undefined)[]): void {
  const ids = settledBeforeCarryOver();
  for (const id of itemIds) if (id) ids.add(id);
  listed = null;
  saveSettled();
}

function saveSettled(): void {
  try {
    const ids = [...settledBeforeCarryOver()];
    storage.set(DOWNLOAD_VIDEO_SETTLED_KEY, JSON.stringify(ids));
    isSettledSaved = true;
  } catch (error) {
    // Remembered until the app is closed, and saved by the next try that has room for it.
    isSettledSaved = false;
    writeErrorLog("Could not note a title not to carry over", error);
  }
}

/** From here on, the previous database is a backup and nothing else. */
function markCarriedOver(): void {
  storage.set(DOWNLOAD_VIDEO_CARRIED_KEY, true);
  storage.remove(DOWNLOAD_VIDEO_SETTLED_KEY);
  settled = null;
  isSettledSaved = true;
}

/**
 * Brings the downloads of the previous database into the store, once: a title deleted since is
 * still in there, and another run would bring it back.
 *
 * Returns false when the storage refused it, as on a full phone. It is not marked as done then,
 * and the next call takes it up where it stopped. Call it once the files of a deleted title are
 * gone: the room they leave can be what it was waiting for, and reading the list does not try
 * again, as screens do that on every render.
 */
export function ensureCarriedOver(): boolean {
  // Nothing was ever downloaded on TV.
  if (Platform.isTV) return true;
  if (storage.getBoolean(DOWNLOAD_VIDEO_CARRIED_KEY)) return true;
  // Before the titles, which can take all the room there is.
  if (!isSettledSaved) saveSettled();
  try {
    carryOverLegacyVideo(settledBeforeCarryOver());
    markCarriedOver();
    return true;
  } catch (error) {
    writeErrorLog("Could not carry the downloads over to the new store", error);
    return false;
  }
}

/** What the carry-over makes of the previous database, but for the titles settled since. */
function convertLegacyDownloads(): ReturnType<typeof toRecord>[] {
  const settledIds = settledBeforeCarryOver();
  return readLegacyDownloads().flatMap((download) => {
    const { Id } = download.item;
    if (!Id || settledIds.has(Id)) return [];
    try {
      return toRecord(download, Id, Date.now());
    } catch {
      // Too damaged to be carried over either, which says so in the log.
      return [];
    }
  });
}

/**
 * What the store has, and the titles the carry-over has not reached as it will give them. The
 * entries it will not keep are not listed, but one with a file of its own is told apart: that
 * file has to go with the title.
 */
function withNotCarriedOver(
  carried: DownloadRecord[],
): Pick<Listed, "items" | "unlisted"> {
  // Not those still on their way: they would hide a version the user has.
  const ids = new Set(
    carried.flatMap(downloadedItemOf).map(({ item }) => item.Id),
  );
  // By record: of the entries of one episode, the carry-over keeps the first that has its file.
  const late = new Map<string, DownloadRecord>();
  const entries = convertLegacyDownloads();
  for (const { record } of entries) {
    // Another version of a title the store has is listed too, or its file would look unused and
    // go with a title that shares it. Without a file, it is one that a new download replaced.
    const existing = getRecord(record.id);
    const isNews = record.state === "done" && existing?.state !== "done";
    if ((existing || ids.has(record.itemId)) && !isNews) continue;
    const picked = late.get(record.id);
    if (!picked || (picked.state !== "done" && isNews)) {
      late.set(record.id, record);
    }
  }
  // The carry-over replaces a record without its file by the entry that has it.
  const kept = carried.filter(({ id }) => late.get(id)?.state !== "done");
  const shown = [...kept, ...late.values()];
  const paths = new Set(
    shown.flatMap(({ files }) => files.map(({ relativePath }) => relativePath)),
  );
  // Any file counts: an entry on a listed video can still have a subtitle of its own.
  const unlisted = entries
    .filter(
      ({ record: { state, files } }) =>
        state === "done" &&
        files.some(({ relativePath }) => !paths.has(relativePath)),
    )
    .flatMap(({ record }) => downloadedItemOf(record));
  return { items: shown.flatMap(downloadedItemOf), unlisted };
}

/**
 * A record is replaced, never changed, so what was built from one stays right for as long as it
 * is there. Saving the progress of one title then costs that title, and not all of them.
 */
const built = new WeakMap<DownloadRecord, DownloadedItem>();

function downloadedItemOf(record: DownloadRecord): DownloadedItem[] {
  const known = built.get(record);
  if (known) return [known];
  // One still on its way has nothing to play yet.
  const item = isFinished(record) ? toDownloadedItem(record) : undefined;
  if (!item) return [];
  built.set(record, item);
  return [item];
}

const byEpisodeOrder = (a: DownloadedItem, b: DownloadedItem): number => {
  const [first, second] = [placeOf(a), placeOf(b)];
  // No number goes last. Two of those are equal, where Infinity minus itself would be NaN.
  const compare = (x = Number.MAX_VALUE, y = Number.MAX_VALUE) => x - y;
  return (
    compare(first.seasonNumber, second.seasonNumber) ||
    compare(first.episodeNumber, second.episodeNumber)
  );
};

/** In the order they were downloaded, but for the episodes of a series, which follow each other. */
function inListOrder(items: DownloadedItem[]): DownloadedItem[] {
  const groups = new Map<unknown, DownloadedItem[]>();
  for (const download of items) {
    const { Type, SeriesId } = download.item;
    const key = Type === "Episode" && SeriesId ? SeriesId : download;
    const group = groups.get(key);
    if (group) group.push(download);
    else groups.set(key, [download]);
  }
  return [...groups.values()].flatMap((group) => group.sort(byEpisodeOrder));
}

interface Listed {
  version: number;
  items: DownloadedItem[];
  /** Other entries of the titles above, each with a file that no title in the list has. */
  unlisted: DownloadedItem[];
  byId: Map<string, DownloadedItem>;
}

/** What the last read built. Screens read this on every render. */
let listed: Listed | null = null;

function readListed(): Listed {
  if (listed?.version === storeVersion()) return listed;

  const isComplete = ensureCarriedOver();
  const records = listRecords();
  const read = isComplete
    ? { items: records.flatMap(downloadedItemOf), unlisted: [] }
    : withNotCarriedOver(records);
  const items = inListOrder(read.items);
  const byId = new Map<string, DownloadedItem>();
  for (const download of items) {
    if (download.item.Id) byId.set(download.item.Id, download);
  }
  listed = { version: storeVersion(), items, unlisted: read.unlisted, byId };
  return listed;
}

/** Every finished download. The list is shared: do not mutate it, nor what it holds. */
export function getAllDownloadedItems(): DownloadedItem[] {
  return readListed().items;
}

/**
 * The entries of a listed title that the list leaves out, for a caller that deletes its files
 * before the title: nothing else leads to theirs.
 */
export function getUnlistedCopies(): DownloadedItem[] {
  return readListed().unlisted;
}

export function getDownloadedItemById(id: string): DownloadedItem | undefined {
  return readListed().byId.get(id);
}

/**
 * Whether a new download leaves nothing of an older one: another version of the title, or the
 * same episode under the id it had before a library scan.
 */
function isReplacedBy(old: DownloadRecord, record: DownloadRecord): boolean {
  if (old.itemId === record.itemId) return true;
  return (
    record.media?.item.Type === "Episode" &&
    old.media?.item.Type === "Episode" &&
    record.seriesId !== undefined &&
    record.seasonNumber !== undefined &&
    record.episodeNumber !== undefined &&
    old.seriesId === record.seriesId &&
    old.seasonNumber === record.seasonNumber &&
    old.episodeNumber === record.episodeNumber
  );
}

/**
 * Lists a download whose transfer has ended and returns those it replaces, whose files are for the
 * caller to delete. One the storage refused to remove is among them but stays listed: its files
 * stay too. Throws when the storage refuses the new one, with nothing replaced.
 */
export function addFinishedRecord(record: DownloadRecord): DownloadedItem[] {
  const isComplete = ensureCarriedOver();
  // Another version still on its way takes this one's place when it finishes, not before.
  const replaced = listRecords().filter(
    (old) =>
      old.id === record.id || (isFinished(old) && isReplacedBy(old, record)),
  );
  const outdated = [...replaced];
  putRecord(record);
  if (!isComplete) {
    // The previous database can still hold the episode this one replaces, carried over or not.
    const legacy = convertLegacyDownloads()
      .map((converted) => converted.record)
      .filter((old) => isReplacedBy(old, record));
    outdated.push(...legacy);
    settleBeforeCarryOver(record.itemId, ...outdated.map((old) => old.itemId));
  }
  // Last, so that an app killed on the way has a title twice rather than not at all. The download
  // is stored by now, so a refusal here must not make it look failed.
  try {
    for (const old of replaced) {
      dropOwnRequests(old, record.wantedBy);
      if (old.id !== record.id) deleteRecord(old.id);
    }
  } catch (error) {
    writeErrorLog("Could not remove a download that was replaced", error);
  }
  return outdated.flatMap(downloadedItemOf);
}

/**
 * Forgets a title and returns every version of it that left the list, whose files are for the
 * caller to delete. One the storage refuses to remove stays listed, and another call finishes it.
 */
export function removeDownloadedItem(id: string): DownloadedItem[] {
  const isComplete = ensureCarriedOver();
  // Read first: a title the carry-over could not reach is only in this list.
  const { items, unlisted } = readListed();
  const isVersion = ({ item }: DownloadedItem) => item.Id === id;
  const refused = forgetAll(listRecords().filter((old) => old.itemId === id));
  if (!isComplete) settleBeforeCarryOver(id);
  return [...items, ...unlisted].filter(
    (old) => isVersion(old) && !isKept(old, refused),
  );
}

/** Drops the requests for this very title. One for more than it, a season or a rule, stays. */
function dropOwnRequests(record: DownloadRecord, except: string[] = []): void {
  for (const id of record.wantedBy) {
    if (!except.includes(id) && getRequest(id)?.itemId === record.itemId) {
      deleteRequest(id);
    }
  }
}

/** The requests go first: one left behind would ask for the title again. */
function forget(record: DownloadRecord): void {
  dropOwnRequests(record);
  removePendingDownloadOf(record);
  deleteRecord(record.id);
}

/** Forgets the finished downloads among these, and returns those the storage kept. */
function forgetAll(records: DownloadRecord[]): DownloadedItem[] {
  const refused: DownloadedItem[] = [];
  for (const record of records) {
    if (!isFinished(record)) continue;
    try {
      forget(record);
    } catch (error) {
      refused.push(...downloadedItemOf(record));
      writeErrorLog("Could not remove a download", error);
    }
  }
  return refused;
}

/**
 * Whether the storage kept the video of this download. By version and file, not by object: the
 * list can have an entry of the previous database in place of the record that stays, on the same
 * video. On another one, that record does not lead to it, and the file has to go.
 */
function isKept(download: DownloadedItem, refused: DownloadedItem[]): boolean {
  return refused.some(
    ({ item, mediaSource, videoFileName }) =>
      item.Id === download.item.Id &&
      mediaSource?.Id === download.mediaSource?.Id &&
      videoFileName === download.videoFileName,
  );
}

/** Saves what changed in a download, such as its watch progress. One deleted since stays so. */
export function updateDownloadedItem(
  id: string,
  download: DownloadedItem,
): void {
  const isComplete = ensureCarriedOver();
  const recordId = recordIdOf(download, id);
  let record = getRecord(recordId);
  const isMissing = record?.lastError?.code === FILE_MISSING_ERROR;
  if ((!record || isMissing) && !isComplete) {
    // One the carry-over could not reach yet plays all the same: it goes in with the change. Made
    // from the previous database, as the list no longer says which subtitles have a file.
    const entries = convertLegacyDownloads().filter(
      (converted) => converted.record.id === recordId,
    );
    // Of two entries, the one that has the file is the one that plays.
    const legacy =
      entries.find((converted) => converted.record.state === "done") ??
      (record ? undefined : entries[0]);
    if (legacy) {
      putRequest(legacy.request);
      record = legacy.record;
    }
  }
  if (!record) return;
  putRecord({
    ...record,
    ...placeOf(download),
    media: mediaOf(download),
    updatedAt: Date.now(),
  });
}

/**
 * Forgets every download and returns those that left the list, whose files are for the caller to
 * delete. A title the storage refuses to remove stays listed, and another call finishes it.
 */
export function clearAllDownloadedItems(): DownloadedItem[] {
  const { items, unlisted } = readListed();
  // Whatever is still in the previous database is to go too, so there is nothing to carry over.
  let isMarked = true;
  try {
    markCarriedOver();
  } catch (error) {
    isMarked = false;
    writeErrorLog("Could not mark the downloads as carried over", error);
  }

  // By record: a title can have two versions, and only one of them be refused.
  const refused = forgetAll(listRecords());
  const removed = [...items, ...unlisted].filter(
    (old) => !isKept(old, refused),
  );
  if (!isMarked) settleBeforeCarryOver(...removed.map(({ item }) => item.Id));
  listed = null;
  return removed;
}
