import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { audioStorageEvents } from "@/providers/AudioStorage";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { bookFromParts } from "@/utils/audiobooks/books";
import {
  bookDownloadError,
  bookDownloadProgress,
  cancelBookDownload,
  deleteBookDownload,
  downloadBook,
} from "@/utils/audiobooks/downloads";
import { getDownloadedBook } from "@/utils/audiobooks/storage";

/** The audio storage: which parts are on the device, which are coming. */
const mockFiles = {
  permanent: new Set<string>(),
  downloading: new Set<string>(),
  /** Parts the server only streams by transcoding. */
  transcoded: new Set<string>(),
  /** Parts the server gives no answer for. */
  unanswered: new Set<string>(),
  /** What happens while a part's stream is asked for. */
  onStream: null as ((id: string) => void | Promise<void>) | null,
};

jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: new (jest.requireActual("eventemitter3").EventEmitter)(),
  isPermanentlyDownloaded: (id?: string) => !!id && mockFiles.permanent.has(id),
  isPermanentDownloading: (id?: string) =>
    !!id && mockFiles.downloading.has(id),
  downloadTrack: async (id: string) => {
    mockFiles.downloading.add(id);
  },
  cancelDownload: (id: string) => {
    mockFiles.downloading.delete(id);
  },
  deleteTrack: async (id: string) => {
    mockFiles.permanent.delete(id);
  },
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: async (_api: unknown, _user: string, itemId: string) => {
    await mockFiles.onStream?.(itemId);
    if (mockFiles.unanswered.has(itemId)) return null;
    return {
      url: `https://jellyfin.example.com/Audio/${itemId}/stream`,
      sessionId: null,
      mediaSource: { Id: itemId, Container: "mp3" },
      isTranscoding: mockFiles.transcoded.has(itemId),
    };
  },
}));

// The SDK puts the query in the URL.
const ITEMS = /^https:\/\/jellyfin\.example\.com\/Items\?/;
const api = makeApi();

const part = (id: string): BaseItemDto => ({
  Id: id,
  Name: id,
  Type: "AudioBook",
  ServerId: "server",
  ParentId: "folder",
  RunTimeTicks: 3_600 * JELLYFIN_TICKS_PER_SECOND,
});

beforeEach(() => {
  clearMmkv();
  mockFiles.permanent.clear();
  mockFiles.downloading.clear();
  mockFiles.transcoded.clear();
  mockFiles.unanswered.clear();
  mockFiles.onStream = null;
  api.mock.reset();
  api.mock.resetHistory();
});

// Reported on #2532 (D1): a book downloaded from a card's menu kept the list's
// copy, without chapters, for as long as it stayed on the device.
describe("downloading a book from a library list", () => {
  test("keeps the book with its chapters", async () => {
    api.mock.onGet(ITEMS).reply(200, {
      Items: [
        {
          ...part("p1"),
          Chapters: [
            { Name: "One", StartPositionTicks: 0 },
            { Name: "Two", StartPositionTicks: 6_000_000_000 },
          ],
        },
      ],
    });

    await downloadBook(api, "user", bookFromParts([part("p1")]));

    expect(getDownloadedBook("p1")?.book.parts[0].Chapters).toEqual([
      { Name: "One", StartPositionTicks: 0 },
      { Name: "Two", StartPositionTicks: 6_000_000_000 },
    ]);
    expect(mockFiles.downloading.has("p1")).toBe(true);
  });

  test("lists the book under the library it was downloaded from", async () => {
    api.mock.onGet(ITEMS).reply(200, { Items: [part("p1")] });

    await downloadBook(api, "user", bookFromParts([part("p1")]), "library");

    expect(getDownloadedBook("p1")?.libraryId).toBe("library");
    // Its play state is that account's: another one is not served it.
    expect(getDownloadedBook("p1")?.account).toBe("server:user");
  });

  test("still downloads when the server cannot tell more", async () => {
    api.mock.onGet(ITEMS).networkError();

    await downloadBook(api, "user", bookFromParts([part("p1")]));

    expect(getDownloadedBook("p1")?.book.id).toBe("p1");
    expect(mockFiles.downloading.has("p1")).toBe(true);
  });
});

// Reported on #2532 (D8): a book of which nothing came down stayed listed as
// downloaded, offline and in the downloads.
describe("a book of which nothing came down", () => {
  const book = bookFromParts([part("p1"), part("p2")]);
  const download = () => downloadBook(api, "user", book);
  /** A part's download failing: the storage tells of it before letting go. */
  const fail = (id: string) => {
    audioStorageEvents.emit("error", {
      itemId: id,
      error: "network",
      permanent: true,
      kind: "audiobook",
    });
    mockFiles.downloading.delete(id);
  };

  test.each([
    [
      "the server only transcodes it",
      async () => {
        mockFiles.transcoded.add("p1");
        mockFiles.transcoded.add("p2");
        await download();
      },
    ],
    [
      "its download is cancelled",
      async () => {
        await download();
        cancelBookDownload(book);
      },
    ],
    [
      "every part failed",
      async () => {
        await download();
        fail("p1");
        fail("p2");
      },
    ],
  ])("is not listed when %s", async (_, happen) => {
    await happen();

    expect(getDownloadedBook(book.id)).toBeNull();
  });

  test.each([
    ["cancelled", () => cancelBookDownload(book)],
    ["failed", () => fail("p2")],
  ])("stays listed with a part on the phone, the rest %s", async (_, end) => {
    mockFiles.permanent.add("p1");
    await download();

    end();

    expect(getDownloadedBook(book.id)?.book.id).toBe(book.id);
  });

  // Found reviewing the D8 fix: the parts after the failed one had not
  // started yet, so the book looked empty.
  test("stays listed when a part fails before the next one started", async () => {
    mockFiles.onStream = (id) => {
      if (id === "p2") fail("p1");
    };

    await download();

    expect(getDownloadedBook(book.id)?.book.id).toBe(book.id);
    expect(mockFiles.downloading.has("p2")).toBe(true);
  });
});

// Reported on #2532 by CodeRabbit: a part with no run time weighed nothing,
// and a book with only that part left read as all on the device.
describe("how much of a book is on the device", () => {
  test("a part with no run time weighs as the others do on average", () => {
    const book = bookFromParts([
      part("timed"),
      { ...part("untimed"), RunTimeTicks: undefined },
    ]);
    mockFiles.permanent.add("timed");

    expect(bookDownloadProgress(book, {})).toBeCloseTo(0.5);
  });

  test("parts of known lengths weigh by their length", () => {
    const book = bookFromParts([
      part("long"),
      { ...part("short"), RunTimeTicks: 1_200 * JELLYFIN_TICKS_PER_SECOND },
    ]);
    mockFiles.permanent.add("long");

    expect(bookDownloadProgress(book, {})).toBeCloseTo(0.75);
  });
});

// Reported on #2532 by CodeRabbit: a book cancelled or deleted while its parts
// were still asked for went on downloading them, with no book to show them;
// and a second start of the same book could leave its parts unlisted.
describe("a book stopped while its download starts", () => {
  const book = bookFromParts([part("p1"), part("p2")]);

  test.each([
    ["cancelled", () => cancelBookDownload(book)],
    ["deleted", () => void deleteBookDownload(book)],
  ])("%s, it downloads nothing more and is not listed", async (_, stop) => {
    mockFiles.onStream = (id) => {
      if (id === "p1") stop();
    };

    await downloadBook(api, "user", book);

    expect([...mockFiles.downloading]).toEqual([]);
    expect(getDownloadedBook(book.id)).toBe(null);
  });

  test("cancelled and started again at once, the new start keeps it listed", async () => {
    let resumeFirst = () => {};
    let asked = 0;
    let again: Promise<unknown> = Promise.resolve();
    mockFiles.onStream = (id) => {
      asked += 1;
      if (asked === 1) {
        cancelBookDownload(book);
        again = downloadBook(api, "user", book);
        return new Promise<void>((resolve) => {
          resumeFirst = resolve;
        });
      }
      // The new start listed the book and asks for its first part: the
      // cancelled one ends now.
      if (id === "p1") {
        resumeFirst();
        return new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    };

    await downloadBook(api, "user", book);
    await again;

    expect([...mockFiles.downloading]).toEqual(["p1", "p2"]);
    expect(getDownloadedBook(book.id)?.book.id).toBe(book.id);
  });

  test("started twice at once, it starts each part once", async () => {
    const asked: string[] = [];
    mockFiles.onStream = (id) => {
      asked.push(id);
    };

    const [first, second] = await Promise.all([
      downloadBook(api, "user", book),
      downloadBook(api, "user", book),
    ]);

    expect(asked).toEqual(["p1", "p2"]);
    expect(first).toEqual({ started: 2, unavailable: 0, failed: 0 });
    expect(second).toEqual(first);
    expect(getDownloadedBook(book.id)?.book.id).toBe(book.id);
  });
});

// Reported on #2532 by CodeRabbit: a part the server did not answer for was
// said to need transcoding, and a start that failed said nothing.
describe("what a download start tells", () => {
  const book = bookFromParts([part("p1"), part("p2"), part("p3")]);

  test("a part with no answer failed; one only transcoded is unavailable", async () => {
    mockFiles.unanswered.add("p2");
    mockFiles.transcoded.add("p3");

    const result = await downloadBook(api, "user", book);

    expect(result).toEqual({ started: 1, unavailable: 1, failed: 1 });
  });

  test.each([
    [
      { started: 1, unavailable: 1, failed: 1 },
      "home.downloads.toasts.download_failed",
    ],
    [
      { started: 1, unavailable: 1, failed: 0 },
      "audiobooks.download_unavailable",
    ],
    [{ started: 2, unavailable: 0, failed: 0 }, null],
  ])("%j says %s", (result, key) => {
    expect(bookDownloadError(result)).toBe(key);
  });
});
