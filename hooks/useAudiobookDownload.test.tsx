import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { audioStorageEvents } from "@/providers/AudioStorage";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { bookFromParts } from "@/utils/audiobooks/books";
import { downloadBook } from "@/utils/audiobooks/downloads";
import { notifyDownloadedBooksChanged } from "@/utils/audiobooks/storage";
import { useAudiobookDownload } from "./useAudiobookDownload";

jest.mock("@/providers/AudioStorage", () => {
  const { EventEmitter } = jest.requireActual("eventemitter3");
  return { audioStorageEvents: new EventEmitter() };
});
const mockStatus = { current: "none" };
jest.mock("@/utils/audiobooks/downloads", () => ({
  bookDownloadStatus: () => mockStatus.current,
  bookDownloadProgress: () => 0,
  deleteBookDownload: jest.fn(),
  downloadBook: jest.fn(async () => ({ unavailable: 0 })),
}));

const book = bookFromParts([
  { Id: "p1", Name: "p1", Type: "AudioBook", ServerId: "s", ParentId: "f" },
]);

// Reported on #2532 (D7): the book page downloaded for a user the server lets
// download nothing.
test.each([
  [true, true],
  [false, false],
  [undefined, false],
])(
  "a download permission of %s lets the book page download: %s",
  async (allowed, offered) => {
    (downloadBook as jest.Mock).mockClear();
    getDefaultStore().set(apiAtom, makeApi());
    getDefaultStore().set(userAtom, {
      Id: "user",
      Policy: { EnableContentDownloading: allowed },
    } as UserDto);
    const { result } = await renderHook(() => useAudiobookDownload(book));

    await act(async () => {
      await result.current.download();
    });

    expect(downloadBook).toHaveBeenCalledTimes(offered ? 1 : 0);
    // The page shows its download button by this.
    expect(result.current.canDownload).toBe(offered);
  },
);

describe("starting a download", () => {
  beforeEach(() => {
    mockStatus.current = "none";
    getDefaultStore().set(apiAtom, makeApi());
    getDefaultStore().set(userAtom, {
      Id: "user",
      Policy: { EnableContentDownloading: true },
    } as UserDto);
  });

  // Reported on #2532 by CodeRabbit: a book partly down read "partial" while
  // its download started, and a second tap started it again.
  test("a book partly down reads downloading while it starts", async () => {
    mockStatus.current = "partial";
    let finish = () => {};
    (downloadBook as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ started: 1, unavailable: 0, failed: 0 });
        }),
    );
    const { result } = await renderHook(() => useAudiobookDownload(book));

    let started: Promise<unknown> = Promise.resolve();
    await act(async () => {
      started = result.current.download();
    });
    expect(result.current.status).toBe("downloading");
    await act(async () => {
      finish();
      await started;
    });
    expect(result.current.status).toBe("partial");
  });

  // Reported on #2532 by CodeRabbit: offline, every library listed the book.
  test("a download from the book's page keeps its library", async () => {
    const { result } = await renderHook(() =>
      useAudiobookDownload(book, "library"),
    );

    await act(async () => {
      await result.current.download();
    });

    expect((downloadBook as jest.Mock).mock.lastCall?.[3]).toBe("library");
  });

  // Reported on #2532 by CodeRabbit: a download cancelled from the book's
  // menu still read as downloading, and the page ignored the button.
  test("a download cancelled elsewhere reads as such", async () => {
    mockStatus.current = "downloading";
    const { result } = await renderHook(() => useAudiobookDownload(book));
    expect(result.current.status).toBe("downloading");

    mockStatus.current = "none";
    await act(async () => notifyDownloadedBooksChanged());

    expect(result.current.status).toBe("none");
  });

  // Reported on #2532 by CodeRabbit: a download started from the menu read
  // "none" on the page until its first part ended.
  test("a download started elsewhere reads as one from its first progress", async () => {
    const { result } = await renderHook(() => useAudiobookDownload(book));
    expect(result.current.status).toBe("none");

    mockStatus.current = "downloading";
    await act(async () => {
      audioStorageEvents.emit("progress", { itemId: "p1", progress: 0.1 });
    });

    expect(result.current.status).toBe("downloading");
  });

  // Reported on #2532 by CodeRabbit: a start that failed returned nothing,
  // and the page said nothing.
  test("a start that fails tells it failed", async () => {
    (downloadBook as jest.Mock).mockRejectedValueOnce(new Error("storage"));
    const { result } = await renderHook(() => useAudiobookDownload(book));

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.download();
    });

    expect(outcome).toEqual({ started: 0, unavailable: 0, failed: 1 });
  });
});
