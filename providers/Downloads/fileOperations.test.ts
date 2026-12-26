import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import type { PendingDownload } from "./pendingDownloads";
import { putRecord, resetStoreCache } from "./store/store";
import type { DownloadRecord } from "./store/types";
import type { DownloadedItem } from "./types";

// Downloads and pending records the cleanup must leave alone.
let mockDownloaded: unknown[] = [];
let mockPending: unknown[] = [];
let mockDatabaseError: Error | undefined;
jest.mock("./database", () => ({
  getAllDownloadedItems: () => {
    if (mockDatabaseError) throw mockDatabaseError;
    return mockDownloaded;
  },
  getDownloadedItemById: () => undefined,
}));
jest.mock("./pendingDownloads", () => ({
  getPendingDownloads: () => mockPending,
}));

import {
  deleteAllAssociatedFiles,
  deleteRecordFiles,
  deleteUnclaimedVideo,
} from "./fileOperations";

const VIDEO = `${DOCUMENTS}/show_s01e01.mp4`;
const SUBTITLE_2 = `${DOCUMENTS}/show_s01e01_subtitle_2.subrip`;
const SUBTITLE_3 = `${DOCUMENTS}/show_s01e01_subtitle_3.subrip`;
const TRICKPLAY = `${DOCUMENTS}/show_s01e01_trickplay`;
const SIDECARS = [SUBTITLE_2, SUBTITLE_3, TRICKPLAY, `${TRICKPLAY}/0.jpg`];

const episode = {
  Id: "item-1",
  Name: "Neverland",
  Type: "Episode",
  SeriesName: "Show",
  ParentIndexNumber: 1,
  IndexNumber: 1,
} as const;

function makeRecord(overrides: Partial<PendingDownload> = {}): PendingDownload {
  return {
    itemId: "item-1",
    status: "downloading",
    enqueuedAt: "2026-10-04T12:00:00.000Z",
    inputUrl: "https://jellyfin.example/Items/item-1/Download",
    videoFileName: "show_s01e01.mp4",
    item: episode,
    mediaSource: {
      MediaStreams: [
        {
          Type: "Subtitle",
          DeliveryMethod: "External",
          Index: 2,
          Codec: "subrip",
          // Rewritten to the local copy by downloadSubtitles before the video is enqueued.
          DeliveryUrl: SUBTITLE_2,
        },
        {
          Type: "Subtitle",
          DeliveryMethod: "External",
          Index: 3,
          Codec: "subrip",
          DeliveryUrl: SUBTITLE_3,
        },
        // An embedded stream has no sidecar file to remove.
        { Type: "Subtitle", DeliveryMethod: "Embed", Index: 4 },
      ],
    },
    maxBitrate: { key: "Max", value: undefined },
    deviceId: "device",
    // downloadTrickplayImages stores `Directory.uri`, which ends in a slash.
    trickPlayData: { path: `${TRICKPLAY}/`, size: 1024 },
    ...overrides,
  } as PendingDownload;
}

/** The same download as the store has it while its transfer runs. */
function onItsWay(overrides?: Partial<PendingDownload>): DownloadRecord {
  const { itemId, item, mediaSource, videoFileName } = makeRecord(overrides);
  return {
    id: `${itemId}.src`,
    itemId,
    mediaSourceId: "src",
    state: "running",
    files: [
      {
        role: "media",
        location: "internal",
        relativePath: videoFileName,
        extension: "mp4",
        sizeBytes: 0,
      },
    ],
    attempts: 0,
    wantedBy: [`episode:${itemId}`],
    media: {
      item,
      mediaSource,
      userData: {
        audioStreamIndex: 0,
        subtitleStreamIndex: -1,
        isTranscoded: false,
      },
    },
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeDownloaded(
  overrides: Partial<DownloadedItem> = {},
): DownloadedItem {
  const record = makeRecord();
  return {
    item: record.item,
    mediaSource: record.mediaSource,
    videoFilePath: VIDEO,
    videoFileSize: 1,
    videoFileName: record.videoFileName,
    trickPlayData: record.trickPlayData,
    userData: {
      audioStreamIndex: 0,
      subtitleStreamIndex: -1,
      isTranscoded: false,
    },
    ...overrides,
  };
}

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  fakeFiles.clear();
  mockDownloaded = [];
  mockPending = [];
  mockDatabaseError = undefined;
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe("deleteRecordFiles", () => {
  // Cancelling a download dropped the pending record but left everything the enqueue step had
  // already written.
  it("removes the subtitles and the trickplay folder of a cancelled download", () => {
    fakeFiles.add(...SIDECARS);
    const record = onItsWay();
    // Still in the store: the record goes after its files.
    putRecord(record);

    deleteRecordFiles(record);

    expect(fakeFiles.remaining()).toEqual([]);
  });

  // Android stages the transfer in `<name>.part` (PartialFile.kt). Native removes it
  // on cancel and on error, but a process killed mid-transfer leaves it for this cleanup.
  it("removes the staging file a killed Android transfer left behind", () => {
    fakeFiles.add(`${VIDEO}.part`);

    deleteRecordFiles(onItsWay());

    expect(fakeFiles.deleted()).toEqual([`${VIDEO}.part`]);
  });

  it("removes a video that landed at its final path", () => {
    fakeFiles.add(VIDEO);

    deleteRecordFiles(onItsWay());

    expect(fakeFiles.deleted()).toEqual([VIDEO]);
  });

  // The subtitle download failed, so DeliveryUrl still points at the server, but on Android
  // File.downloadFileAsync streams into the destination and leaves what it got. Left there,
  // the next attempt finds the file and takes the truncated copy for the real one.
  it("removes the partial file of a subtitle whose download failed", () => {
    fakeFiles.add(SUBTITLE_2);

    deleteRecordFiles(
      onItsWay({
        mediaSource: {
          MediaStreams: [
            {
              Type: "Subtitle",
              DeliveryMethod: "External",
              Index: 2,
              Codec: "subrip",
              DeliveryUrl: "/Videos/item-1/item-1/Subtitles/2/0/Stream.subrip",
            },
          ],
        },
      }),
    );

    expect(fakeFiles.deleted()).toEqual([SUBTITLE_2]);
  });

  it("cleans up after a start that failed before the record was saved", () => {
    fakeFiles.add(...SIDECARS);

    deleteRecordFiles(onItsWay());

    expect(fakeFiles.remaining()).toEqual([]);
  });

  it("does nothing when nothing was written", () => {
    deleteRecordFiles(onItsWay({ mediaSource: {}, trickPlayData: undefined }));

    expect(fakeFiles.deleted()).toEqual([]);
  });

  // Cleanup runs on failure paths (native error, lost download), where a throw would skip the
  // error handling that follows it.
  describe("never throws", () => {
    it("still removes what it can when a file cannot be deleted", () => {
      fakeFiles.add(SUBTITLE_2, TRICKPLAY);
      fakeFiles.lock(SUBTITLE_2);

      expect(() => deleteRecordFiles(onItsWay())).not.toThrow();
      expect(fakeFiles.deleted()).toEqual([TRICKPLAY]);
    });

    // Without the other downloads there is no telling which files are shared, so nothing goes.
    it("deletes nothing when the downloads database cannot be read", () => {
      fakeFiles.add(...SIDECARS);
      mockDatabaseError = new SyntaxError("Unexpected end of JSON input");

      expect(() => deleteRecordFiles(onItsWay())).not.toThrow();
      expect(fakeFiles.deleted()).toEqual([]);
    });
  });

  // An older version of the app named both after the title.
  it("keeps the files that a finished title shares with another version of it", () => {
    fakeFiles.add(VIDEO, ...SIDECARS);
    const record: DownloadRecord = { ...onItsWay(), state: "done" };
    const own = makeDownloaded();
    mockDownloaded = [
      own,
      { ...own, mediaSource: { ...own.mediaSource, Id: "4k" } },
    ];

    deleteRecordFiles(record);
    expect(fakeFiles.deleted()).toEqual([]);

    mockDownloaded = [own];
    deleteRecordFiles(record);
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // The names come from the video's, never from a stored DeliveryUrl, so nothing the server puts
  // in one can steer the cleanup to another file.
  describe("only removes files the app wrote", () => {
    it.each([
      ["a server path", "/Videos/item-1/item-1/Subtitles/2/0/Stream.subrip"],
      ["a local file elsewhere", "file:///elsewhere/other_subtitle_2.subrip"],
      ["another download's subtitle", `${DOCUMENTS}/other_subtitle_2.subrip`],
      ["a parent directory", `${DOCUMENTS}/..`],
    ])("ignores a DeliveryUrl that names %s", (_label, deliveryUrl) => {
      fakeFiles.add(
        `${DOCUMENTS}/Stream.subrip`,
        `${DOCUMENTS}/other_subtitle_2.subrip`,
        `${DOCUMENTS}/..`,
      );

      deleteRecordFiles(
        onItsWay({
          mediaSource: {
            MediaStreams: [
              {
                Type: "Subtitle",
                DeliveryMethod: "External",
                Index: 2,
                Codec: "subrip",
                DeliveryUrl: deliveryUrl,
              },
            ],
          },
        }),
      );

      expect(fakeFiles.deleted()).toEqual([]);
    });

    // The subtitle extension is the stream's codec, which is the server's to choose. The writer
    // strips what is not safe in a file name, and the cleanup has to land on the name it wrote.
    it("removes the subtitle written for a codec with a path in it, and nothing that path points at", () => {
      const written = `${DOCUMENTS}/show_s01e01_subtitle_2.srt__________Library_x`;
      fakeFiles.add(
        written,
        `${DOCUMENTS}/show_s01e01_subtitle_2.srt/../../../Library/x`,
      );

      deleteRecordFiles(
        onItsWay({
          mediaSource: {
            MediaStreams: [
              {
                Type: "Subtitle",
                DeliveryMethod: "External",
                Index: 2,
                Codec: "srt/../../../Library/x",
              },
            ],
          },
        }),
      );

      expect(fakeFiles.deleted()).toEqual([written]);
    });

    it.each([
      ["a parent-directory prefix", "../../Library/secret.mp4"],
      ["a nested path", "sub/dir.mp4"],
      ["a bare parent directory", ".."],
      ["an empty name", ""],
    ])("never deletes a video file name with %s", (_label, videoFileName) => {
      fakeFiles.add(
        `${DOCUMENTS}/../../Library/secret.mp4`,
        `${DOCUMENTS}/../../Library/secret.mp4.part`,
        `${DOCUMENTS}/sub/dir.mp4`,
        `${DOCUMENTS}/..`,
        `${DOCUMENTS}/.part`,
        `${DOCUMENTS}/_trickplay`,
        `${DOCUMENTS}/../../Library/secret_trickplay`,
        `${DOCUMENTS}/sub/dir_trickplay`,
      );

      deleteRecordFiles(onItsWay({ videoFileName }));

      expect(fakeFiles.deleted()).toEqual([]);
    });
  });

  // An older version named a download after its title, which is the same for movies of one title
  // and year or for episodes without a number: a cancelled one it started can share every file
  // name with another one.
  describe("leaves files that belong to another download alone", () => {
    const everyFile = [VIDEO, `${VIDEO}.part`, ...SIDECARS];
    const sameNames = { ...episode, Id: "item-2" };

    it("keeps the files of a finished download with the same names", () => {
      fakeFiles.add(...everyFile);
      mockDownloaded = [makeDownloaded({ item: sameNames })];

      deleteRecordFiles(onItsWay());

      expect(fakeFiles.deleted()).toEqual([]);
    });

    // A download saved before videoFileName existed only carries the path.
    it("keeps the video of a finished download that has no videoFileName", () => {
      fakeFiles.add(VIDEO);
      mockDownloaded = [
        makeDownloaded({ item: sameNames, videoFileName: undefined }),
      ];

      deleteRecordFiles(onItsWay());

      expect(fakeFiles.deleted()).toEqual([]);
    });

    it("keeps the files of another pending download with the same names", () => {
      fakeFiles.add(...everyFile);
      mockPending = [makeRecord({ itemId: "item-2", item: sameNames })];

      deleteRecordFiles(onItsWay());

      expect(fakeFiles.deleted()).toEqual([]);
    });

    it("keeps the files of a finished download of the same item (a re-download)", () => {
      fakeFiles.add(...everyFile);
      mockDownloaded = [makeDownloaded()];

      deleteRecordFiles(onItsWay());

      expect(fakeFiles.deleted()).toEqual([]);
    });

    it("ignores its own pending record", () => {
      fakeFiles.add(...SIDECARS);
      mockPending = [makeRecord()];

      deleteRecordFiles(onItsWay());

      expect(fakeFiles.remaining()).toEqual([]);
    });
  });
});

describe("deleteUnclaimedVideo", () => {
  // What native hands back with the completion event: a plain path, not a file:// uri.
  const reported = "/documents/show_s01e01.mp4";

  it("removes a video no download accounts for", () => {
    fakeFiles.add(VIDEO, ...SIDECARS);

    deleteUnclaimedVideo(reported);

    expect(fakeFiles.deleted()).toEqual([VIDEO]);
  });

  // The completion event of a download can arrive after reconciliation has finalized it.
  it("keeps the video of a finished download", () => {
    fakeFiles.add(VIDEO);
    mockDownloaded = [makeDownloaded()];

    deleteUnclaimedVideo(reported);

    expect(fakeFiles.deleted()).toEqual([]);
  });

  // The item was cancelled and downloaded again before the first transfer reported back.
  it("keeps a video a pending download is about to replace", () => {
    fakeFiles.add(VIDEO);
    mockPending = [makeRecord()];

    deleteUnclaimedVideo(reported);

    expect(fakeFiles.deleted()).toEqual([]);
  });

  it("deletes nothing when the downloads database cannot be read", () => {
    fakeFiles.add(VIDEO);
    mockDatabaseError = new Error("corrupt");

    expect(() => deleteUnclaimedVideo(reported)).not.toThrow();

    expect(fakeFiles.deleted()).toEqual([]);
  });

  it("does nothing when the video is already gone", () => {
    deleteUnclaimedVideo(reported);

    expect(fakeFiles.deleted()).toEqual([]);
  });
});

describe("deleteAllAssociatedFiles", () => {
  // The stored trickplay path ends in a slash, and taking its last segment gave "": the folder
  // of every deleted download stayed on disk.
  it("removes the video, the subtitles and the trickplay folder", () => {
    fakeFiles.add(VIDEO, ...SIDECARS);

    deleteAllAssociatedFiles(makeDownloaded());

    expect(fakeFiles.remaining()).toEqual([]);
  });

  // The title can have changed on the server since, and the names above were made from it.
  it("finds every file of a renamed item", () => {
    fakeFiles.add(VIDEO, ...SIDECARS);

    deleteAllAssociatedFiles(
      makeDownloaded({ item: { ...episode, SeriesName: "Renamed" } }),
    );

    expect(fakeFiles.remaining()).toEqual([]);
  });

  // A download saved before videoFileName existed only carries the path.
  it("finds the other files of a download that only stored its path", () => {
    fakeFiles.add(VIDEO, ...SIDECARS);

    deleteAllAssociatedFiles(makeDownloaded({ videoFileName: undefined }));

    expect(fakeFiles.remaining()).toEqual([]);
  });

  // deleteFileByType deletes the files before it takes the item out of the database.
  it("is not held back by the item's own database entry", () => {
    fakeFiles.add(VIDEO, ...SIDECARS);
    mockDownloaded = [makeDownloaded()];

    deleteAllAssociatedFiles(makeDownloaded());

    expect(fakeFiles.remaining()).toEqual([]);
  });

  it.each([
    [
      "finished",
      () => {
        mockDownloaded = [
          makeDownloaded({ item: { ...episode, Id: "item-2" } }),
        ];
      },
    ],
    [
      "pending",
      () => {
        mockPending = [makeRecord({ itemId: "item-2" })];
      },
    ],
  ])(
    "keeps the files a %s download with the same names still uses",
    (_label, arrange) => {
      fakeFiles.add(VIDEO, ...SIDECARS);
      arrange();

      deleteAllAssociatedFiles(makeDownloaded());

      expect(fakeFiles.deleted()).toEqual([]);
    },
  );

  // The database relabels an original file's embedded subtitles Embed, the text ones a download
  // made before then had fetched as files included: their files are still the download's.
  it.each([
    ["an older", "show_s01e01"],
    ["a new", "item-1.source-1"],
  ])(
    "removes the file of a subtitle the database relabelled embedded, for %s download",
    (_label, stem) => {
      const video = `${DOCUMENTS}/${stem}.mp4`;
      fakeFiles.add(video, `${DOCUMENTS}/${stem}_subtitle_2.subrip`);

      deleteAllAssociatedFiles(
        makeDownloaded({
          videoFilePath: video,
          videoFileName: `${stem}.mp4`,
          mediaSource: {
            MediaStreams: [
              {
                Type: "Subtitle",
                DeliveryMethod: "Embed",
                Index: 2,
                Codec: "subrip",
                IsExternal: false,
              },
            ],
          },
        }),
      );

      expect(fakeFiles.remaining()).toEqual([]);
    },
  );
});
