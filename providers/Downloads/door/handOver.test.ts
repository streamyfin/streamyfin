import {
  DOWNLOAD_CONVERSION_RETRY_LIMIT,
  DOWNLOAD_NETWORK_LOSS_GRACE_MS,
  DOWNLOAD_ORIGINAL_RETRY_LIMIT,
  DOWNLOAD_RETRY_DELAYS_MS,
  DOWNLOAD_RETRY_INTERVAL_MS,
} from "@/constants/Downloads";
import { nativeDownloads } from "@/test-utils/backgroundDownloader";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import type { DownloadRecord } from "../store/types";
import { handOver } from "./handOver";
import {
  deleteTransfer,
  getTransfer,
  putTransfer,
  type Transfer,
} from "./transferStore";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);

const ID = "film.source";
const HEADERS = { Authorization: "secret" };

const record = (overrides: Partial<DownloadRecord> = {}): DownloadRecord => ({
  id: ID,
  itemId: "film",
  mediaSourceId: "source",
  state: "queued",
  files: [
    {
      role: "media",
      location: "internal",
      relativePath: "film.source.mkv",
      extension: "mkv",
      sizeBytes: 0,
    },
  ],
  attempts: 0,
  wantedBy: ["movie:film:source"],
  media: {
    item: { Id: "film", Name: "A film", Type: "Movie" },
    mediaSource: { Id: "source" },
    userData: {
      audioStreamIndex: 0,
      subtitleStreamIndex: -1,
      isTranscoded: false,
    },
  },
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const converted = (overrides: Partial<DownloadRecord> = {}): DownloadRecord => {
  const original = record(overrides);
  return {
    ...original,
    media: original.media && {
      ...original.media,
      mediaSource: { Id: "source", TranscodingUrl: "/videos/film/stream.mp4" },
    },
  };
};

const transfer: Transfer = {
  url: "https://jellyfin.example.com/Items/film/Download",
  deviceId: "device-1",
  maxBitrate: { key: "Max", value: undefined },
  activityMetadata: {
    itemId: "film",
    title: "A film",
    subtitle: "2026",
    labels: { downloading: "Downloading" },
  },
};

const sent = () => nativeDownloads.callsTo("enqueueDownload")[0];

beforeEach(() => {
  clearMmkv();
  nativeDownloads.clear();
  putTransfer(ID, transfer);
});

describe("handing a title over to native", () => {
  test("sends the address, the file, the headers and the retry policy of the app", async () => {
    await handOver(record(), transfer, HEADERS);
    expect(sent()).toEqual([
      "enqueueDownload",
      transfer.url,
      "/documents/film.source.mkv",
      transfer.activityMetadata,
      HEADERS,
      {
        transcoded: false,
        keptBytes: 0,
        allowMetered: true,
        retry: {
          limit: DOWNLOAD_ORIGINAL_RETRY_LIMIT,
          delaysMs: DOWNLOAD_RETRY_DELAYS_MS,
          intervalMs: DOWNLOAD_RETRY_INTERVAL_MS,
          networkLossGraceMs: DOWNLOAD_NETWORK_LOSS_GRACE_MS,
        },
      },
    ]);
  });

  test("resumes an original from the bytes it kept", async () => {
    await handOver(record({ resume: { keptBytes: 512 } }), transfer, undefined);
    expect(sent()?.[5]).toMatchObject({ transcoded: false, keptBytes: 512 });
  });

  test("starts a conversion over, whatever its record says it kept", async () => {
    await handOver(
      converted({ resume: { keptBytes: 512 } }),
      transfer,
      undefined,
    );
    expect(sent()?.[5]).toMatchObject({
      transcoded: true,
      keptBytes: 0,
      retry: { limit: DOWNLOAD_CONVERSION_RETRY_LIMIT },
    });
  });

  // Native counts its own tries from 0 for a title it did not have, and a conversion has one in all.
  test.each([1, 3])(
    "leaves a conversion no new try after %i",
    async (attempts) => {
      await handOver(converted({ attempts }), transfer, undefined);
      expect(sent()?.[5]).toMatchObject({ retry: { limit: 0 } });
    },
  );

  test("leaves an original all its new tries", async () => {
    await handOver(record({ attempts: 3 }), transfer, undefined);
    expect(sent()?.[5]).toMatchObject({
      retry: { limit: DOWNLOAD_ORIGINAL_RETRY_LIMIT },
    });
  });

  // Native echoes that id in every event, which is how they find their record.
  test("names the item even when no activity could be prepared", async () => {
    await handOver(
      record(),
      { ...transfer, activityMetadata: undefined },
      undefined,
    );
    expect(sent()?.[3]).toEqual({
      itemId: "film",
      title: "A film",
      subtitle: "",
      labels: {},
    });
  });

  test("keeps the task of one that started at once", async () => {
    nativeDownloads.answerEnqueue(() => 7);
    expect(await handOver(record(), transfer, undefined)).toBe(7);
    expect(getTransfer(ID)).toEqual({ ...transfer, taskId: 7 });
  });

  // Android numbers its tasks again in each process: an old number is another download's.
  test("forgets the former task of one that waits, and never keeps -1", async () => {
    putTransfer(ID, { ...transfer, taskId: 3 });
    expect(
      await handOver(record(), { ...transfer, taskId: 3 }, undefined),
    ).toBe(-1);
    expect(getTransfer(ID)).toEqual(transfer);
  });

  test("does not bring back a transfer that was dropped meanwhile", async () => {
    nativeDownloads.answerEnqueue(() => {
      deleteTransfer(ID);
      return 7;
    });
    await handOver(record(), transfer, undefined);
    expect(getTransfer(ID)).toBeUndefined();
  });

  test("does not give its task to a newer transfer of the same title", async () => {
    const newer = { ...transfer, url: `${transfer.url}?PlaySessionId=2` };
    nativeDownloads.answerEnqueue(() => {
      putTransfer(ID, newer);
      return 7;
    });
    await handOver(record(), transfer, undefined);
    expect(getTransfer(ID)).toEqual(newer);
  });

  // A file cut short is told by that length. The title can start before native answers.
  test.each([{ isInNative: true }, { isInNative: false }])(
    "keeps the length that is noted while native answers: %o",
    async (options) => {
      nativeDownloads.answerEnqueue(() => {
        putTransfer(ID, { ...transfer, taskId: 7, hasContentLength: false });
        return -1;
      });
      await handOver(record(), transfer, HEADERS, options);
      expect(getTransfer(ID)?.hasContentLength).toBe(false);
    },
  );

  test("forgets the length of an earlier transfer, before native can start", async () => {
    const earlier = { ...transfer, hasContentLength: false };
    putTransfer(ID, earlier);
    let atStart: Transfer | undefined;
    nativeDownloads.answerEnqueue(() => {
      atStart = getTransfer(ID);
      return 7;
    });
    await handOver(record(), earlier, undefined);
    expect(atStart).toEqual(transfer);
    expect(getTransfer(ID)).toEqual({ ...transfer, taskId: 7 });
  });

  test("keeps the length of a transfer native still has", async () => {
    const current = { ...transfer, hasContentLength: false };
    putTransfer(ID, current);
    await handOver(record(), current, HEADERS, { isInNative: true });
    expect(getTransfer(ID)).toEqual(current);
  });

  // Native has the download by then: the next opening reads the task from its list.
  test("does not fail when the storage refuses the task", async () => {
    nativeDownloads.answerEnqueue(() => 7);
    fillDisk();
    expect(await handOver(record(), transfer, undefined)).toBe(7);
  });

  test.each([
    ["a path", "../../Library/film.mkv"],
    ["nothing", ""],
  ])("refuses a file named with %s", async (_label, relativePath) => {
    const [file] = record().files;
    const unsafe = record({ files: [{ ...file!, relativePath }] });
    await expect(handOver(unsafe, transfer, undefined)).rejects.toThrow();
    expect(nativeDownloads.calls()).toEqual([]);
  });
});
