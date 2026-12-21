import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { AUDIOBOOK_PROGRESS_KEY } from "@/constants/Audiobooks";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { bookFromParts } from "@/utils/audiobooks/books";
import {
  registerDownloadedBook,
  setLocalProgress,
  unregisterDownloadedBook,
} from "@/utils/audiobooks/storage";
import { storage } from "@/utils/mmkv";
import {
  useAudiobook,
  useAudiobookLibrary,
  useAudiobookProgressMap,
} from "./useAudiobookLibrary";

jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => ({ progressRevision: 0 }),
}));
const mockNetwork = { isConnected: true };
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => ({
    isConnected: mockNetwork.isConnected,
    serverConnected: true,
  }),
}));

const LIBRARY: BaseItemDto = { Id: "library", Type: "CollectionFolder" };
const folder = (Id: string, Name: string, ParentId: string): BaseItemDto => ({
  Id,
  Name,
  Type: "Folder",
  ParentId,
});
const track = (
  Id: string,
  ParentId: string,
  IndexNumber: number,
): BaseItemDto => ({
  Id,
  Name: `Track ${IndexNumber}`,
  Type: "AudioBook",
  ParentId,
  IndexNumber,
  RunTimeTicks: 3_600 * JELLYFIN_TICKS_PER_SECOND,
});

/** A server holding these items, answering the reads a book page makes. */
const serve = (items: BaseItemDto[]) => {
  const api = makeApi();
  const byId = new Map(items.map((item) => [item.Id, item]));
  const ancestors = (id?: string | null): BaseItemDto[] => {
    const parent = byId.get(byId.get(id ?? "")?.ParentId ?? "");
    return parent ? [parent, ...ancestors(parent.Id)] : [LIBRARY];
  };
  api.mock.onGet(/\/Items\/[^/?]+\/Ancestors/).reply((config) => {
    const id = config.url?.match(/\/Items\/([^/?]+)\//)?.[1];
    return [200, ancestors(id)];
  });
  api.mock.onGet(/\/Items\/[^/?]+\?/).reply((config) => {
    const id = config.url?.match(/\/Items\/([^/?]+)\?/)?.[1];
    return [200, byId.get(id)];
  });
  api.mock.onGet(/\/Items\?/).reply((config) => {
    const query = new URL(config.url ?? "", "https://x").searchParams;
    const parentId = query.get("parentId");
    const under = (item: BaseItemDto): boolean =>
      item.ParentId === parentId ||
      (query.get("recursive") === "true" &&
        !!byId.get(item.ParentId ?? "") &&
        under(byId.get(item.ParentId ?? "")!));
    const types = query.getAll("includeItemTypes");
    const typed = (item: BaseItemDto) =>
      types.length === 0 || types.includes(item.Type ?? "");
    return [200, { Items: items.filter(under).filter(typed) }];
  });
  getDefaultStore().set(apiAtom, api);
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
};

// Reported on #2532 (D9): the page of a book ripped into disc folders showed
// the disc of the part it opened from.
test("a book's page holds every disc of the book", async () => {
  serve([
    folder("contes", "Contes humoristiques", "root"),
    folder("cd1", "CD 1", "contes"),
    folder("cd2", "CD 2", "contes"),
    track("1-1", "cd1", 1),
    track("1-2", "cd1", 2),
    track("2-1", "cd2", 1),
    track("2-2", "cd2", 2),
  ]);

  const { result } = await renderHook(() => useAudiobook("2-1"), {
    wrapper: QueryWrapper,
  });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.book?.parts.map((part) => part.Id)).toEqual([
    "1-1",
    "1-2",
    "2-1",
    "2-2",
  ]);
  expect(result.current.book?.title).toBe("Contes humoristiques");
});

// Found reviewing the D9 fix: with a file of its own before the discs (an
// intro), the book is that file's, and its page read the folder alone.
test("a book's page holds its own files and its discs", async () => {
  serve([
    folder("bookx", "Book X", "root"),
    folder("cd1", "CD 1", "bookx"),
    folder("cd2", "CD 2", "bookx"),
    track("intro", "bookx", 0),
    track("1-1", "cd1", 1),
    track("2-1", "cd2", 1),
  ]);

  const { result } = await renderHook(() => useAudiobook("intro"), {
    wrapper: QueryWrapper,
  });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.book?.parts.map((part) => part.Id)).toEqual([
    "intro",
    "1-1",
    "2-1",
  ]);
});

// Reported on #2532 by CodeRabbit: offline, a book deleted from its card
// stayed in the library until the screen was opened again.
test("offline, a book deleted from the device leaves the library", async () => {
  mockNetwork.isConnected = false;
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
  registerDownloadedBook(
    bookFromParts([
      { Id: "kept", Name: "kept", Type: "AudioBook", ServerId: "server" },
    ]),
  );
  const { result } = await renderHook(() => useAudiobookLibrary("library"), {
    wrapper: QueryWrapper,
  });
  expect(result.current.books.map((b) => b.id)).toEqual(["kept"]);

  await act(async () => unregisterDownloadedBook("kept"));

  expect(result.current.books).toEqual([]);
  mockNetwork.isConnected = true;
});

// Reported on #2532 by CodeRabbit: offline, a library listed the books
// downloaded from the server's other libraries too.
test("offline, a library lists its own downloaded books", async () => {
  mockNetwork.isConnected = false;
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
  const downloaded = (id: string) =>
    bookFromParts([
      { Id: id, Name: id, Type: "AudioBook", ServerId: "server" },
    ]);
  registerDownloadedBook(downloaded("mine"), { libraryId: "library" });
  registerDownloadedBook(downloaded("theirs"), {
    libraryId: "other-library",
  });

  const { result } = await renderHook(() => useAudiobookLibrary("library"), {
    wrapper: QueryWrapper,
  });

  expect(result.current.books.map((b) => b.id)).toEqual(["mine"]);
  // Still mounted: the removals update the hook.
  await act(async () => {
    unregisterDownloadedBook("mine");
    unregisterDownloadedBook("theirs");
  });
  mockNetwork.isConnected = true;
});

// Reported on #2532 by CodeRabbit: each book of a library read the whole
// progress record again, a thousand reads for a thousand books.
test("a library's places are read from the device once", async () => {
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
  setLocalProgress("server:user", {
    bookId: "b2",
    partIndex: 0,
    partPosition: 60,
    updatedAt: 1,
  });
  const books = ["b1", "b2", "b3"].map((id) =>
    bookFromParts([
      {
        Id: id,
        Name: id,
        Type: "AudioBook",
        ServerId: "server",
        RunTimeTicks: 600 * JELLYFIN_TICKS_PER_SECOND,
      },
    ]),
  );
  const read = jest.spyOn(storage, "getString");

  const { result } = await renderHook(() => useAudiobookProgressMap(books));

  const reads = read.mock.calls.filter(
    ([key]) => key === AUDIOBOOK_PROGRESS_KEY,
  );
  expect(reads).toHaveLength(1);
  expect(result.current.get("b2")?.listened).toBe(60);
  read.mockRestore();
});

// Reported on #2532 by CodeRabbit: offline, a shared download gave a second
// account the first one's place in the book.
describe("offline, a book another account downloaded", () => {
  const shared = bookFromParts([
    {
      Id: "shared",
      Name: "shared",
      Type: "AudioBook",
      ServerId: "server",
      UserData: { Key: "k", Played: true },
    },
  ]);
  beforeEach(() => {
    mockNetwork.isConnected = false;
    getDefaultStore().set(userAtom, { Id: "second", ServerId: "server" });
    registerDownloadedBook(shared, { account: "server:first" });
  });
  afterEach(async () => {
    // Before the hook unmounts: the removal updates it.
    await act(async () => unregisterDownloadedBook("shared"));
    mockNetwork.isConnected = true;
  });

  test("lists without the other account's play state", async () => {
    const { result } = await renderHook(() => useAudiobookLibrary("library"), {
      wrapper: QueryWrapper,
    });

    expect(result.current.books[0].parts[0].UserData).toBeUndefined();
  });

  test("opens without the other account's play state", async () => {
    const { result } = await renderHook(() => useAudiobook("shared"), {
      wrapper: QueryWrapper,
    });

    expect(result.current.book?.id).toBe("shared");
    expect(result.current.book?.parts[0].UserData).toBeUndefined();
  });
});
