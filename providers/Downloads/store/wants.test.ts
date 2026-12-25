import { DOWNLOAD_REQUEST_KEY_PREFIX } from "@/constants/Downloads";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";
import {
  getRecord,
  getRequest,
  listRecords,
  putRecord,
  resetStoreCache,
} from "./store";
import type {
  DownloadRecord,
  DownloadRequest,
  DownloadRequestKind,
} from "./types";
import {
  attachRequest,
  detachRequest,
  listUnwantedRecords,
  requestId,
} from "./wants";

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

const request = (
  kind: DownloadRequestKind,
  itemId: string,
): DownloadRequest => ({
  id: requestId(kind, itemId),
  kind,
  itemId,
  origin: kind === "series-rule" ? "rule" : "manual",
  allowMetered: true,
  createdAt: 1,
});

const ids = (records: DownloadRecord[]) => records.map(({ id }) => id);

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
});

it("names a request by what it asks for, and by its version when it names one", () => {
  expect(requestId("movie", "a")).toBe("movie:a");
  expect(requestId("movie", "a", "s")).toBe("movie:a:s");
});

it("keeps a track two albums want until both let go", () => {
  putRecord(record("track"));
  attachRequest(request("album", "A1"), ["track"]);
  attachRequest(request("album", "A2"), ["track"]);
  expect(detachRequest("album:A1")).toEqual([]);
  expect(ids(detachRequest("album:A2"))).toEqual(["track"]);
});

it("never hands a manually taken episode to the rule", () => {
  putRecord(record("E1"));
  putRecord(record("E2"));
  attachRequest(request("episode", "E1"), ["E1"]);
  attachRequest(request("series-rule", "S1"), ["E1", "E2"]);
  expect(ids(detachRequest("series-rule:S1"))).toEqual(["E2"]);
  expect(getRecord("E1")?.wantedBy).toEqual(["episode:E1"]);
});

it("does not list a request attached twice two times", () => {
  putRecord(record("E1"));
  attachRequest(request("episode", "E1"), ["E1"]);
  attachRequest(request("episode", "E1"), ["E1"]);
  expect(getRecord("E1")?.wantedBy).toEqual(["episode:E1"]);
});

it("adds a title to a request that already has some", () => {
  putRecord(record("t1"));
  putRecord(record("t2"));
  attachRequest(request("playlist", "P"), ["t1"]);
  attachRequest(request("playlist", "P"), ["t2"]);
  expect(ids(detachRequest("playlist:P"))).toEqual(["t1", "t2"]);
});

it("leaves the records to the caller, and still knows them after a relaunch", () => {
  putRecord(record("E1"));
  attachRequest(request("episode", "E1"), ["E1"]);
  resetStoreCache();
  expect(getRequest("episode:E1")).toEqual(request("episode", "E1"));
  detachRequest("episode:E1");
  resetStoreCache();
  expect(getRequest("episode:E1")).toBeUndefined();
  expect(listRecords()).toMatchObject([{ id: "E1", wantedBy: [] }]);
});

it("ignores a title that has no record", () => {
  attachRequest(request("episode", "gone"), ["gone"]);
  expect(listRecords()).toEqual([]);
  expect(detachRequest("episode:gone")).toEqual([]);
});

const KILLED = "killed";

/** Runs `change` for the app to be killed at its nth write, then starts it again. */
const killedAtWrite = (nth: number, change: () => void) => {
  const { set, remove } = storage;
  let writes = 0;
  const write = () => {
    writes++;
    if (writes >= nth) throw new Error(KILLED);
  };
  const spies = [
    jest.spyOn(storage, "set").mockImplementation((key, value) => {
      write();
      set(key, value);
    }),
    jest.spyOn(storage, "remove").mockImplementation((key) => {
      write();
      return remove(key);
    }),
  ];
  try {
    change();
  } catch (error) {
    if ((error as Error).message !== KILLED) throw error;
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  resetStoreCache();
};

const WRITES = [1, 2, 3, 4, 5, 6];

// Its files are still to be deleted, and nothing but the store knows it.
it.each(WRITES)(
  "finds a title nothing wants after a detach cut at write %i",
  (nth) => {
    for (const id of ["t1", "t2"]) putRecord(record(id));
    attachRequest(request("album", "A"), ["t1", "t2"]);
    killedAtWrite(nth, () => detachRequest("album:A"));
    if (getRequest("album:A")) detachRequest("album:A");
    expect(ids(listUnwantedRecords())).toEqual(["t1", "t2"]);
  },
);

it.each(WRITES)(
  "never gives up a title a saved request wants after an attach cut at write %i",
  (nth) => {
    for (const id of ["t1", "t2"]) putRecord(record(id));
    attachRequest(request("album", "A"), ["t1", "t2"]);
    killedAtWrite(nth, () =>
      attachRequest(request("playlist", "P"), ["t1", "t2"]),
    );
    const isSaved = !!getRequest("playlist:P");
    expect(ids(detachRequest("album:A"))).toEqual(isSaved ? [] : ["t1", "t2"]);
  },
);

// The detach dropped the request but not every mention of it. Asked for again with another
// title, the request must not take the first one back.
it("does not take back a title a cut detach had let go", () => {
  for (const id of ["t1", "t2"]) putRecord(record(id));
  attachRequest(request("playlist", "P"), ["t1"]);
  // The removal and the index, so t1 still names the request.
  killedAtWrite(3, () => detachRequest("playlist:P"));
  expect(getRecord("t1")?.wantedBy).toEqual(["playlist:P"]);
  attachRequest(request("playlist", "P"), ["t2"]);
  expect(ids(listUnwantedRecords())).toEqual(["t1"]);
  expect(getRecord("t2")?.wantedBy).toEqual(["playlist:P"]);
});

it("finds nothing unwanted while a request wants every title", () => {
  putRecord(record("t1"));
  attachRequest(request("album", "A"), ["t1"]);
  expect(listUnwantedRecords()).toEqual([]);
});

// Not being able to read who wants a title is no proof that nobody does.
describe("a saved request that cannot be read", () => {
  const damageRequest = (id: string) => {
    storage.set(`${DOWNLOAD_REQUEST_KEY_PREFIX}${id}`, "{");
    resetStoreCache();
  };

  beforeEach(() => {
    for (const id of ["t1", "t2"]) putRecord(record(id));
    attachRequest(request("playlist", "P"), ["t1", "t2"]);
  });

  it("still wants its titles", () => {
    attachRequest(request("album", "A"), ["t1"]);
    damageRequest("playlist:P");
    expect(listUnwantedRecords()).toEqual([]);
    expect(detachRequest("album:A")).toEqual([]);
  });

  it("keeps its titles when it is saved again with one more", () => {
    putRecord(record("t3"));
    damageRequest("playlist:P");
    attachRequest(request("playlist", "P"), ["t3"]);
    expect(ids(detachRequest("playlist:P"))).toEqual(["t1", "t2", "t3"]);
  });

  it("lets its titles go once it is dropped", () => {
    damageRequest("playlist:P");
    expect(ids(detachRequest("playlist:P"))).toEqual(["t1", "t2"]);
  });
});
