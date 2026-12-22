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

interface StoreCache {
  records: Map<string, DownloadRecord>;
  requests: Map<string, DownloadRequest>;
}

/** The whole store, read once: MMKV is synchronous, but parsing on every render is not free. */
let cache: StoreCache | null = null;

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
    storage.set(DOWNLOAD_STORE_INDEX_KEY, JSON.stringify(index));
  }
  return index;
}

function readEntries<T extends { id: string }>(
  prefix: string,
  ids: string[],
): Map<string, T> {
  const entries = new Map<string, T>();
  for (const id of ids) {
    const key = `${prefix}${id}`;
    const entry = parse(key) as T | null | undefined;
    if (entry?.id === id) entries.set(id, entry);
    // An id without its key is an entry the app was killed before writing: nothing is lost.
    else if (storage.contains(key)) {
      writeErrorLog("Skipped a download entry that cannot be read", { key });
    }
  }
  return entries;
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

function writeIndex({ records, requests }: StoreCache): void {
  const index: StoreIndex = {
    records: [...records.keys()],
    requests: [...requests.keys()],
  };
  storage.set(DOWNLOAD_STORE_INDEX_KEY, JSON.stringify(index));
}

/**
 * The index is written before a new entry and after a deleted one. The app can be killed in
 * between, and an id without an entry is skipped on load, while an entry without an id would be
 * a download that takes space and shows nowhere.
 */
function put<T extends { id: string }>(
  entries: Map<string, T>,
  prefix: string,
  entry: T,
): void {
  const isNew = !entries.has(entry.id);
  entries.set(entry.id, entry);
  if (isNew) writeIndex(loaded());
  storage.set(`${prefix}${entry.id}`, JSON.stringify(entry));
}

function remove<T>(entries: Map<string, T>, prefix: string, id: string): void {
  storage.remove(`${prefix}${id}`);
  if (entries.delete(id)) writeIndex(loaded());
}

/**
 * What the getters below return is the stored object itself. Do not mutate it: put a changed
 * copy, so that the disk and the memory keep saying the same thing.
 */
export function putRecord(record: DownloadRecord): void {
  put(loaded().records, DOWNLOAD_RECORD_KEY_PREFIX, record);
}

export function getRecord(id: string): DownloadRecord | undefined {
  return loaded().records.get(id);
}

export function listRecords(): DownloadRecord[] {
  return [...loaded().records.values()];
}

export function deleteRecord(id: string): void {
  remove(loaded().records, DOWNLOAD_RECORD_KEY_PREFIX, id);
}

export function putRequest(request: DownloadRequest): void {
  put(loaded().requests, DOWNLOAD_REQUEST_KEY_PREFIX, request);
}

export function getRequest(id: string): DownloadRequest | undefined {
  return loaded().requests.get(id);
}

export function listRequests(): DownloadRequest[] {
  return [...loaded().requests.values()];
}

export function deleteRequest(id: string): void {
  remove(loaded().requests, DOWNLOAD_REQUEST_KEY_PREFIX, id);
}

/** Drops what is in memory, so a spec reads the storage again as a new launch would. */
export function resetStoreCache(): void {
  cache = null;
}
