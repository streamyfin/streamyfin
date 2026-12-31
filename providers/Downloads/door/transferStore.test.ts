import { DOWNLOAD_TRANSFER_KEY_PREFIX } from "@/constants/Downloads";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";
import {
  deleteTransfer,
  getTransfer,
  listTransferIds,
  putTransfer,
  resetTransferTasks,
  type Transfer,
} from "./transferStore";

const transfer = (overrides: Partial<Transfer> = {}): Transfer => ({
  url: "https://jellyfin.example.com/Items/film/Download?ApiKey=SECRET_TOKEN",
  deviceId: "device-1",
  maxBitrate: { key: "Max", value: undefined },
  ...overrides,
});

const OTHER_KEY = "downloads.v3.record.film.source";

beforeEach(() => {
  clearMmkv();
  storage.set(OTHER_KEY, "a record");
});

describe("what a transfer needs, next to its record", () => {
  test("is read back as it was written", () => {
    const written = transfer({ taskId: 4, hasContentLength: true });
    putTransfer("film.source", written);
    expect(getTransfer("film.source")).toEqual(written);
  });

  test("is written and deleted without touching any other key", () => {
    putTransfer("film.source", transfer());
    putTransfer("episode.source", transfer());
    deleteTransfer("film.source");

    expect(getTransfer("film.source")).toBeUndefined();
    expect(storage.getAllKeys().sort()).toEqual([
      OTHER_KEY,
      `${DOWNLOAD_TRANSFER_KEY_PREFIX}episode.source`,
    ]);
    expect(storage.getString(OTHER_KEY)).toBe("a record");
  });

  test("forgets its task with the process, and nothing else", () => {
    putTransfer("film.source", transfer({ taskId: 4, hasContentLength: true }));
    expect(
      storage.getString(`${DOWNLOAD_TRANSFER_KEY_PREFIX}film.source`),
    ).not.toContain("taskId");
    resetTransferTasks();
    expect(getTransfer("film.source")).toEqual(
      transfer({ hasContentLength: true }),
    );
  });

  test("does not take the task of the transfer it replaces", () => {
    putTransfer("film.source", transfer({ taskId: 4 }));
    putTransfer("film.source", transfer());
    expect(getTransfer("film.source")?.taskId).toBeUndefined();

    putTransfer("film.source", transfer({ taskId: 4 }));
    deleteTransfer("film.source");
    putTransfer("film.source", transfer());
    expect(getTransfer("film.source")?.taskId).toBeUndefined();
  });

  test("is listed by record", () => {
    putTransfer("film.source", transfer());
    putTransfer("episode.source", transfer());
    expect(listTransferIds()).toEqual(["film.source", "episode.source"]);
  });

  test.each(["{", "null", "{}"])(
    "counts as missing when it cannot be read: %s",
    (stored) => {
      storage.set(`${DOWNLOAD_TRANSFER_KEY_PREFIX}film.source`, stored);
      expect(getTransfer("film.source")).toBeUndefined();
    },
  );

  test("deleting one that is not there does nothing", () => {
    expect(() => deleteTransfer("film.source")).not.toThrow();
  });
});
