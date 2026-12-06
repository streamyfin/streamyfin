import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { bookFromParts } from "@/utils/audiobooks/books";
import { downloadBook } from "@/utils/audiobooks/downloads";
import { useAudiobookDownload } from "./useAudiobookDownload";

jest.mock("@/providers/AudioStorage", () => {
  const { EventEmitter } = jest.requireActual("eventemitter3");
  return { audioStorageEvents: new EventEmitter() };
});
jest.mock("@/utils/audiobooks/downloads", () => ({
  bookDownloadStatus: () => "none",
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
