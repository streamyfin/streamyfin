import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { toast } from "sonner-native";
import {
  chooseAction,
  showActionSheetWithOptions,
} from "@/test-utils/actionSheet";
import { router } from "@/test-utils/expoRouter";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { bookFromParts } from "@/utils/audiobooks/books";
import { downloadBook } from "@/utils/audiobooks/downloads";
import { useAudiobookOptions } from "./useAudiobookOptions";

jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => ({}),
}));
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
}));
jest.mock("@/providers/AudioStorage", () => {
  const { EventEmitter } = jest.requireActual("eventemitter3");
  return { audioStorageEvents: new EventEmitter() };
});
jest.mock("@/utils/audiobooks/downloads", () => ({
  ...jest.requireActual("@/utils/audiobooks/downloads"),
  bookDownloadStatus: () => "none",
  cancelBookDownload: jest.fn(),
  deleteBookDownload: jest.fn(),
  downloadBook: jest.fn(),
}));

const book = bookFromParts([
  { Id: "p1", Name: "p1", Type: "AudioBook", ServerId: "s", ParentId: "f" },
]);

// Reported on #2532 (D7): the menu offered a download to a user the server
// lets download nothing.
test.each([
  [true, true],
  [false, false],
  [undefined, false],
])(
  "a download permission of %s offers the download: %s",
  async (allowed, offered) => {
    getDefaultStore().set(apiAtom, makeApi());
    getDefaultStore().set(userAtom, {
      Id: "user",
      Policy: { EnableContentDownloading: allowed },
    } as UserDto);
    const { result } = await renderHook(() => useAudiobookOptions());

    await act(async () => result.current(book));

    const labels: string[] =
      showActionSheetWithOptions.mock.calls.at(-1)?.[0].options;
    expect(labels.includes("audiobooks.download")).toBe(offered);
  },
);

// Reported on #2532 by CodeRabbit: a part the server did not answer for was
// told as one that needs transcoding.
test("a download the server did not answer for says it failed", async () => {
  getDefaultStore().set(apiAtom, makeApi());
  getDefaultStore().set(userAtom, {
    Id: "user",
    Policy: { EnableContentDownloading: true },
  } as UserDto);
  jest
    .mocked(downloadBook)
    .mockResolvedValueOnce({ started: 0, unavailable: 0, failed: 1 });
  const { result } = await renderHook(() => useAudiobookOptions());
  await act(async () => result.current(book));
  const labels: string[] =
    showActionSheetWithOptions.mock.calls.at(-1)?.[0].options;

  await act(async () => {
    await chooseAction(labels.indexOf("audiobooks.download"));
  });

  expect(toast.error).toHaveBeenLastCalledWith(
    "home.downloads.toasts.download_failed",
  );
});

// Reported on #2532 by CodeRabbit: the library a book was downloaded from was
// not kept, and offline every library listed it.
test("a download from a library's card keeps the library", async () => {
  getDefaultStore().set(apiAtom, makeApi());
  getDefaultStore().set(userAtom, {
    Id: "user",
    Policy: { EnableContentDownloading: true },
  } as UserDto);
  jest
    .mocked(downloadBook)
    .mockResolvedValueOnce({ started: 1, unavailable: 0, failed: 0 });
  const { result } = await renderHook(() => useAudiobookOptions("library"));
  await act(async () => result.current(book));
  const labels: string[] =
    showActionSheetWithOptions.mock.calls.at(-1)?.[0].options;

  await act(async () => {
    await chooseAction(labels.indexOf("audiobooks.download"));
  });

  expect(jest.mocked(downloadBook).mock.lastCall?.[3]).toBe("library");
});

// Reported on #2532 by CodeRabbit: from a downloaded book, which has no
// library, the author's page opened with none and stayed empty.
test("going to the author of a book with no library takes the book along", async () => {
  getDefaultStore().set(apiAtom, makeApi());
  const written = bookFromParts([
    {
      Id: "w1",
      Name: "w1",
      Type: "AudioBook",
      ServerId: "s",
      ParentId: "f",
      AlbumArtist: "Someone",
    },
  ]);
  const { result } = await renderHook(() => useAudiobookOptions());
  await act(async () => result.current(written));
  const labels: string[] =
    showActionSheetWithOptions.mock.calls.at(-1)?.[0].options;

  await act(async () => {
    await chooseAction(labels.indexOf("audiobooks.go_to_author"));
  });

  expect(router.push).toHaveBeenLastCalledWith({
    pathname: "/audiobooks/author/[author]",
    params: { author: "Someone", bookId: "w1" },
  });
});
