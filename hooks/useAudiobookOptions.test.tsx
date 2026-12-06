import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { showActionSheetWithOptions } from "@/test-utils/actionSheet";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { bookFromParts } from "@/utils/audiobooks/books";
import { useAudiobookOptions } from "./useAudiobookOptions";

jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => ({}),
}));
jest.mock("@/utils/audiobooks/downloads", () => ({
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
