import { Platform } from "react-native";
import {
  DOWNLOAD_VIDEO_CARRIED_KEY,
  DOWNLOAD_VIDEO_SETTLED_KEY,
} from "@/constants/Downloads";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { removePendingDownloadOf } from "./pendingDownloads";
import {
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
import type { DownloadRecord, DownloadRequest } from "./store/types";
import type { DownloadedItem } from "./types";

let settled: Set<string> | null = null;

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
  try {
    storage.set(DOWNLOAD_VIDEO_SETTLED_KEY, JSON.stringify([...ids]));
  } catch (error) {
    // Remembered until the app is closed. The room the deletion makes is most often enough for
    // the next read to finish the carry-over before that.
    writeErrorLog("Could not note a title not to carry over", error);
  }
}

/** From here on, the previous database is a backup and nothing else. */
function markCarriedOver(): void {
  storage.set(DOWNLOAD_VIDEO_CARRIED_KEY, true);
  storage.remove(DOWNLOAD_VIDEO_SETTLED_KEY);
  settled = null;
}

/**
 * Brings the downloads of the previous database into the store, once: a title deleted since is
 * still in there, and another run would bring it back.
 *
 * Returns false when the storage refused it, as on a full phone. It is not marked as done then,
 * and the next call takes it up where it stopped.
 */
function ensureCarriedOver(): boolean {
  // Nothing was ever downloaded on TV.
  if (Platform.isTV) return true;
  if (storage.getBoolean(DOWNLOAD_VIDEO_CARRIED_KEY)) return true;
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

/** The titles the carry-over has not reached, as the store will give them once it has. */
function readNotCarriedOver(carried: DownloadedItem[]): DownloadedItem[] {
  const ids = new Set(carried.map(({ item }) => item.Id));
  return convertLegacyDownloads().flatMap(({ record }) =>
    ids.has(record.itemId) ? [] : (toDownloadedItem(record) ?? []),
  );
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
  byId: Map<string, DownloadedItem>;
}

/** What the last read built. Screens read this on every render. */
let listed: Listed | null = null;

function readListed(): Listed {
  if (listed?.version === storeVersion()) return listed;

  const isComplete = ensureCarriedOver();
  const stored = listRecords().flatMap(downloadedItemOf);
  const items = inListOrder(
    isComplete ? stored : [...stored, ...readNotCarriedOver(stored)],
  );
  const byId = new Map<string, DownloadedItem>();
  for (const download of items) {
    if (download.item.Id) byId.set(download.item.Id, download);
  }
  listed = { version: storeVersion(), items, byId };
  return listed;
}

/** Every finished download. The list is shared: do not mutate it, nor what it holds. */
export function getAllDownloadedItems(): DownloadedItem[] {
  return readListed().items;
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
 * Adds a finished download and returns those it replaces, whose files are for the caller to
 * delete. One the storage refused to remove is among them but stays listed: its files stay too.
 */
export function addDownloadedItem(download: DownloadedItem): DownloadedItem[] {
  const itemId = download.item.Id;
  if (!itemId) return [];
  const { record, request } = toRecord(download, itemId, Date.now());
  return addFinishedRecord(record, request);
}

/**
 * The same for a record that was in the store while its transfer ran: who wants it and when it was
 * asked for stay. Throws when the storage refuses it, with nothing replaced.
 */
export function addFinishedRecord(
  record: DownloadRecord,
  request?: DownloadRequest,
): DownloadedItem[] {
  const isComplete = ensureCarriedOver();
  // Another version still on its way takes this one's place when it finishes, not before.
  const replaced = listRecords().filter(
    (old) =>
      old.id === record.id || (isFinished(old) && isReplacedBy(old, record)),
  );
  const outdated = [...replaced];
  if (request) putRequest(request);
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

/** Forgets a download and returns it. Its files are still there, for the caller to delete. */
export function removeDownloadedItem(id: string): DownloadedItem | undefined {
  const isComplete = ensureCarriedOver();
  // Read first: a title the carry-over could not reach is only in this list.
  const removed = getDownloadedItemById(id);
  for (const record of listRecords()) {
    if (record.itemId === id && isFinished(record)) forget(record);
  }
  if (!isComplete) settleBeforeCarryOver(id);
  return removed;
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

/** Saves what changed in a download, such as its watch progress. One deleted since stays so. */
export function updateDownloadedItem(
  id: string,
  download: DownloadedItem,
): void {
  const isComplete = ensureCarriedOver();
  const recordId = recordIdOf(download, id);
  let record = getRecord(recordId);
  if (!record && !isComplete) {
    // One the carry-over could not reach yet plays all the same: it goes in with the change. Made
    // from the previous database, as the list no longer says which subtitles have a file.
    const legacy = convertLegacyDownloads().find(
      (converted) => converted.record.id === recordId,
    );
    if (legacy) putRequest(legacy.request);
    record = legacy?.record;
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
  const titles = getAllDownloadedItems();
  // Whatever is still in the previous database is to go too, so there is nothing to carry over.
  let isMarked = true;
  try {
    markCarriedOver();
  } catch (error) {
    isMarked = false;
    writeErrorLog("Could not mark the downloads as carried over", error);
  }

  const kept = new Set<string>();
  for (const record of listRecords()) {
    if (!isFinished(record)) continue;
    try {
      forget(record);
    } catch (error) {
      kept.add(record.itemId);
      writeErrorLog("Could not remove a download", error);
    }
  }

  const removed = titles.filter(({ item }) => item.Id && !kept.has(item.Id));
  if (!isMarked) settleBeforeCarryOver(...removed.map(({ item }) => item.Id));
  listed = null;
  return removed;
}
