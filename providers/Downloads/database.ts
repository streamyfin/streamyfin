import { Platform } from "react-native";
import { DOWNLOAD_VIDEO_CARRIED_KEY } from "@/constants/Downloads";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import {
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

/**
 * Titles deleted while the storage refuses the carry-over. Deleting them makes the room it needs,
 * so the read that follows finishes it, and must not bring them back.
 */
const deletedBeforeCarryOver = new Set<string>();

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
    carryOverLegacyVideo(deletedBeforeCarryOver);
    storage.set(DOWNLOAD_VIDEO_CARRIED_KEY, true);
    deletedBeforeCarryOver.clear();
    return true;
  } catch (error) {
    writeErrorLog("Could not carry the downloads over to the new store", error);
    return false;
  }
}

/** The titles the carry-over has not reached, as the store will give them once it has. */
function readNotCarriedOver(carried: DownloadedItem[]): DownloadedItem[] {
  const ids = new Set(carried.map(({ item }) => item.Id));
  return readLegacyDownloads().flatMap((download) => {
    const { Id } = download.item;
    if (!Id || ids.has(Id) || deletedBeforeCarryOver.has(Id)) return [];
    try {
      return toDownloadedItem(toRecord(download, Id, 0).record) ?? [];
    } catch {
      // Too damaged to be carried over either, which says so in the log.
      return [];
    }
  });
}

/**
 * A record is replaced, never changed, so what was built from one stays right for as long as it
 * is there. Saving the progress of one title then costs that title, and not all of them.
 */
const built = new WeakMap<DownloadRecord, DownloadedItem>();

function downloadedItemOf(record: DownloadRecord): DownloadedItem[] {
  const known = built.get(record);
  if (known) return [known];
  const item = toDownloadedItem(record);
  // A record the engine has not finished has nothing to show here yet.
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
 * same episode under the id it had before a library scan. Both have the same file name.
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

/** Adds a finished download, in place of the one it replaces. */
export function addDownloadedItem(download: DownloadedItem): void {
  const itemId = download.item.Id;
  if (!itemId) return;
  ensureCarriedOver();

  const { record, request } = toRecord(download, itemId, Date.now());
  const replaced = listRecords().filter((old) => isReplacedBy(old, record));
  putRequest(request);
  putRecord(record);
  // Last, so that an app killed on the way has a title twice rather than not at all. The download
  // is stored by now, so a refusal here must not make it look failed.
  try {
    for (const old of replaced) {
      dropOwnRequests(old, request.id);
      if (old.id !== record.id) deleteRecord(old.id);
    }
  } catch (error) {
    writeErrorLog("Could not remove a download that was replaced", error);
  }
}

/** Forgets a download and returns it. Its files are still there, for the caller to delete. */
export function removeDownloadedItem(id: string): DownloadedItem | undefined {
  const isComplete = ensureCarriedOver();
  // Read first: a title the carry-over could not reach is only in this list.
  const removed = getDownloadedItemById(id);
  for (const record of listRecords()) {
    if (record.itemId === id && record.media) forget(record);
  }
  if (!isComplete) {
    deletedBeforeCarryOver.add(id);
    listed = null;
  }
  return removed;
}

/** Drops the requests for this very title. One for more than it, a season or a rule, stays. */
function dropOwnRequests(record: DownloadRecord, except?: string): void {
  for (const id of record.wantedBy) {
    if (id !== except && getRequest(id)?.itemId === record.itemId) {
      deleteRequest(id);
    }
  }
}

/** The requests go first: one left behind would ask for the title again. */
function forget(record: DownloadRecord): void {
  dropOwnRequests(record);
  deleteRecord(record.id);
}

/** Saves what changed in a download, such as its watch progress. One deleted since stays so. */
export function updateDownloadedItem(
  id: string,
  download: DownloadedItem,
): void {
  const isComplete = ensureCarriedOver();
  const record = getRecord(recordIdOf(download, id));
  if (!record) {
    // One the carry-over could not reach yet plays all the same: it goes in with the change.
    if (!isComplete && getDownloadedItemById(id)) addDownloadedItem(download);
    return;
  }
  putRecord({
    ...record,
    ...placeOf(download),
    media: mediaOf(download),
    updatedAt: Date.now(),
  });
}

export function clearAllDownloadedItems(): void {
  // Whatever is still in the previous database is to go too, so there is nothing to carry over.
  storage.set(DOWNLOAD_VIDEO_CARRIED_KEY, true);
  deletedBeforeCarryOver.clear();
  listed = null;
  for (const record of listRecords()) {
    if (record.media) forget(record);
  }
}
