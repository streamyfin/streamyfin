import {
  DOWNLOAD_RECORD_KEY_PREFIX,
  DOWNLOAD_REQUEST_KEY_PREFIX,
  DOWNLOAD_STORE_INDEX_KEY,
} from "@/constants/Downloads";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import type { DownloadRecord, DownloadRequest } from "./types";

interface StoreIndex {
  records: string[];
  requests: string[];
}

interface Entries<T> {
  prefix: string;
  /**
   * What the index names, in order. An entry that cannot be read keeps its place here, so that
   * its key is not left behind with nothing pointing at it.
   */
  ids: Set<string>;
  byId: Map<string, T>;
}

interface StoreCache {
  records: Entries<DownloadRecord>;
  requests: Entries<DownloadRequest>;
}

/** The whole store, read once: MMKV is synchronous, but parsing on every render is not free. */
let cache: StoreCache | null = null;
let version = 0;

/** Changes whenever what the store holds may have, for a reader that keeps what it built. */
export const storeVersion = (): number => version;

function parse(key: string): unknown {
  const stored = storage.getString(key);
  if (stored === undefined) return undefined;
  try {
    return JSON.parse(stored);
  } catch {
    return undefined;
  }
}

function idsWithPrefix(prefix: string): string[] {
  return storage
    .getAllKeys()
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
}

function readIndex(): StoreIndex {
  const stored = parse(DOWNLOAD_STORE_INDEX_KEY) as
    | Partial<StoreIndex>
    | null
    | undefined;
  if (Array.isArray(stored?.records) && Array.isArray(stored.requests)) {
    return { records: stored.records, requests: stored.requests };
  }

  const index = {
    records: idsWithPrefix(DOWNLOAD_RECORD_KEY_PREFIX),
    requests: idsWithPrefix(DOWNLOAD_REQUEST_KEY_PREFIX),
  };
  if (index.records.length > 0 || index.requests.length > 0) {
    try {
      storage.set(DOWNLOAD_STORE_INDEX_KEY, JSON.stringify(index));
    } catch (error) {
      // Only a repair: the next launch finds the same entries by their keys.
      writeErrorLog("Could not save the rebuilt downloads index", error);
    }
  }
  return index;
}

function readEntries<T extends { id: string }>(
  prefix: string,
  indexed: string[],
): Entries<T> {
  // The app can be killed between naming a new entry and writing it: that id stands for nothing.
  const ids = indexed.filter((id) => storage.contains(`${prefix}${id}`));
  const byId = new Map<string, T>();
  for (const id of ids) {
    const key = `${prefix}${id}`;
    const entry = parse(key) as T | null | undefined;
    if (entry?.id === id) byId.set(id, entry);
    else writeErrorLog("Skipped a download entry that cannot be read", { key });
  }
  return { prefix, ids: new Set(ids), byId };
}

function loaded(): StoreCache {
  if (cache === null) {
    const index = readIndex();
    cache = {
      records: readEntries(DOWNLOAD_RECORD_KEY_PREFIX, index.records),
      requests: readEntries(DOWNLOAD_REQUEST_KEY_PREFIX, index.requests),
    };
  }
  return cache;
}

function writeIndex(): void {
  const { records, requests } = loaded();
  const index: StoreIndex = {
    records: [...records.ids],
    requests: [...requests.ids],
  };
  storage.set(DOWNLOAD_STORE_INDEX_KEY, JSON.stringify(index));
}

/**
 * The index is written before a new entry and after a deleted one. The app can be killed in
 * between, and an id without an entry is skipped on load, while an entry without an id would be
 * a download that takes space and shows nowhere.
 *
 * A write or a removal the storage refuses throws. The memory changes last, so that it never
 * holds more than the disk and the next try writes everything again.
 */
function put<T extends { id: string }>(entries: Entries<T>, entry: T): void {
  const { ids, prefix, byId } = entries;
  if (!ids.has(entry.id)) {
    ids.add(entry.id);
    try {
      writeIndex();
    } catch (error) {
      ids.delete(entry.id);
      throw error;
    }
  }
  storage.set(`${prefix}${entry.id}`, JSON.stringify(entry));
  byId.set(entry.id, entry);
  version++;
}

function remove<T>({ ids, prefix, byId }: Entries<T>, id: string): void {
  const key = `${prefix}${id}`;
  // False is also the answer for a key that is not there.
  if (!storage.remove(key) && storage.contains(key)) {
    throw new Error(`The storage could not remove ${key}`);
  }
  byId.delete(id);
  version++;
  if (!ids.delete(id)) return;
  try {
    writeIndex();
  } catch (error) {
    // The entry is gone, and an id that stands for nothing is dropped on load. Thrown, this would
    // stop the caller before it deletes the files of what it can no longer find.
    writeErrorLog("Could not take a removed entry off the index", error);
  }
}

/**
 * What the getters below return is the stored object itself. Do not mutate it: put a changed
 * copy, so that the disk and the memory keep saying the same thing.
 */
export function putRecord(record: DownloadRecord): void {
  put(loaded().records, record);
}

export function getRecord(id: string): DownloadRecord | undefined {
  return loaded().records.byId.get(id);
}

export function listRecords(): DownloadRecord[] {
  return [...loaded().records.byId.values()];
}

export function deleteRecord(id: string): void {
  remove(loaded().records, id);
}

export function putRequest(request: DownloadRequest): void {
  put(loaded().requests, request);
}

export function getRequest(id: string): DownloadRequest | undefined {
  return loaded().requests.byId.get(id);
}

/**
 * Whether the storage holds this request, even one that cannot be read. To delete what nothing
 * wants, ask this and not {@link getRequest}, which cannot tell the two apart.
 */
export function isRequestSaved(id: string): boolean {
  const { byId, prefix } = loaded().requests;
  return byId.has(id) || storage.contains(`${prefix}${id}`);
}

export function listRequests(): DownloadRequest[] {
  return [...loaded().requests.byId.values()];
}

export function deleteRequest(id: string): void {
  remove(loaded().requests, id);
}

/** Drops what is in memory, so a spec reads the storage again as a new launch would. */
export function resetStoreCache(): void {
  cache = null;
  version++;
}
