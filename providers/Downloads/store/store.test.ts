import {
  DOWNLOAD_RECORD_KEY_PREFIX,
  DOWNLOAD_REQUEST_KEY_PREFIX,
  DOWNLOAD_STORE_INDEX_KEY,
} from "@/constants/Downloads";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";
import {
  deleteRecord,
  deleteRequest,
  getRecord,
  getRequest,
  listRecords,
  listRequests,
  putRecord,
  putRequest,
  resetStoreCache,
} from "./store";
import type { DownloadRecord, DownloadRequest } from "./types";

const record = (id: string): DownloadRecord => ({
  id,
  itemId: id,
  mediaSourceId: id,
  state: "done",
  files: [],
  attempts: 0,
  wantedBy: [],
  createdAt: 1,
  updatedAt: 1,
});

const request = (id: string): DownloadRequest => ({
  id,
  kind: "movie",
  itemId: id,
  origin: "manual",
  allowMetered: true,
  createdAt: 1,
});

/** What the next launch of the app starts from: the storage, and nothing in memory. */
const relaunch = () => resetStoreCache();

const recordIds = () => listRecords().map(({ id }) => id);

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
});

it("gives back a record after the cache is dropped", () => {
  putRecord(record("a"));
  relaunch();
  expect(getRecord("a")).toEqual(record("a"));
});

it("gives back a request after the cache is dropped", () => {
  putRequest(request("movie:a"));
  relaunch();
  expect(getRequest("movie:a")).toEqual(request("movie:a"));
  expect(listRequests()).toEqual([request("movie:a")]);
});

it("replaces a record that is already there", () => {
  putRecord(record("a"));
  putRecord({ ...record("a"), state: "failed" });
  relaunch();
  expect(listRecords()).toEqual([{ ...record("a"), state: "failed" }]);
});

it("writes one key per record", () => {
  putRecord(record("a"));
  const stored = storage.getString(`${DOWNLOAD_RECORD_KEY_PREFIX}a`);
  expect(stored).toBeDefined();
  putRecord(record("b"));
  expect(storage.getString(`${DOWNLOAD_RECORD_KEY_PREFIX}a`)).toBe(stored);
});

it.each([
  ["is cut short", "{"],
  ["is not an object", "null"],
  ["has no id", "{}"],
])("skips a record that %s and keeps the others", (_label, damaged) => {
  for (const id of ["a", "b", "c"]) putRecord(record(id));
  storage.set(`${DOWNLOAD_RECORD_KEY_PREFIX}b`, damaged);
  relaunch();
  expect(recordIds()).toEqual(["a", "c"]);
  expect(getRecord("b")).toBeUndefined();
});

it.each([
  ["is missing", undefined],
  ["is cut short", "{"],
  ["has no lists", "{}"],
])("rebuilds the index when it %s", (_label, index) => {
  putRecord(record("a"));
  putRecord(record("b"));
  putRequest(request("movie:a"));
  if (index === undefined) storage.remove(DOWNLOAD_STORE_INDEX_KEY);
  else storage.set(DOWNLOAD_STORE_INDEX_KEY, index);
  relaunch();
  expect(recordIds().sort()).toEqual(["a", "b"]);
  expect(listRequests()).toEqual([request("movie:a")]);
});

// A full phone refuses the rebuilt index too, and what the store holds can still be read then.
it("reads what is there when the rebuilt index cannot be saved", () => {
  putRecord(record("a"));
  storage.remove(DOWNLOAD_STORE_INDEX_KEY);
  relaunch();
  const set = jest.spyOn(storage, "set").mockImplementation(() => {
    throw new Error("disk full");
  });
  try {
    expect(recordIds()).toEqual(["a"]);
  } finally {
    set.mockRestore();
  }
});

it("keeps the rebuilt index for the next launch", () => {
  putRecord(record("a"));
  const index = storage.getString(DOWNLOAD_STORE_INDEX_KEY);
  storage.remove(DOWNLOAD_STORE_INDEX_KEY);
  relaunch();
  listRecords();
  expect(storage.getString(DOWNLOAD_STORE_INDEX_KEY)).toBe(index);
});

it("forgets a deleted record", () => {
  putRecord(record("a"));
  putRecord(record("b"));
  deleteRecord("a");
  expect(getRecord("a")).toBeUndefined();
  expect(storage.contains(`${DOWNLOAD_RECORD_KEY_PREFIX}a`)).toBe(false);
  relaunch();
  expect(recordIds()).toEqual(["b"]);
});

it("forgets a deleted request", () => {
  putRequest(request("movie:a"));
  deleteRequest("movie:a");
  expect(storage.contains(`${DOWNLOAD_REQUEST_KEY_PREFIX}movie:a`)).toBe(false);
  relaunch();
  expect(listRequests()).toEqual([]);
});

// The app can be killed between the two writes a new entry takes. An entry the index does not
// name would be a download that is on the disk and on no screen, so the index goes first.
it("never leaves a record the index does not name", () => {
  const write = storage.set;
  const set = jest.spyOn(storage, "set").mockImplementation((key, value) => {
    if (key === DOWNLOAD_STORE_INDEX_KEY) throw new Error("killed");
    write(key, value);
  });
  expect(() => putRecord(record("a"))).toThrow("killed");
  set.mockRestore();
  expect(storage.contains(`${DOWNLOAD_RECORD_KEY_PREFIX}a`)).toBe(false);
});

it("names a record saved on a second try after the storage refused the first", () => {
  const set = jest.spyOn(storage, "set").mockImplementation(() => {
    throw new Error("disk full");
  });
  expect(() => putRecord(record("a"))).toThrow("disk full");
  expect(getRecord("a")).toBeUndefined();
  set.mockRestore();
  putRecord(record("a"));
  relaunch();
  expect(recordIds()).toEqual(["a"]);
});

it("still names a record it cannot read once another is added", () => {
  putRecord(record("a"));
  storage.set(`${DOWNLOAD_RECORD_KEY_PREFIX}a`, "{");
  relaunch();
  putRecord(record("b"));
  const index = JSON.parse(storage.getString(DOWNLOAD_STORE_INDEX_KEY) ?? "{}");
  expect(index.records).toEqual(["a", "b"]);
});

// MMKV answers false both for a key it does not have and for one it could not remove. Forgotten
// in the second case, the entry would come back the day the index is rebuilt.
it("keeps a record the storage refuses to remove", () => {
  putRecord(record("a"));
  const remove = jest.spyOn(storage, "remove").mockReturnValue(false);
  expect(() => deleteRecord("a")).toThrow();
  remove.mockRestore();
  expect(getRecord("a")).toEqual(record("a"));
  relaunch();
  expect(recordIds()).toEqual(["a"]);
  deleteRecord("a");
  expect(recordIds()).toEqual([]);
});

it("deletes a record that is not there without a word", () => {
  expect(() => deleteRecord("gone")).not.toThrow();
});
