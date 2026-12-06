import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { bookFromParts } from "@/utils/audiobooks/books";
import { downloadBook } from "@/utils/audiobooks/downloads";
import { getDownloadedBook } from "@/utils/audiobooks/storage";

/** The audio storage: which parts are on the device, which are coming. */
const mockFiles = {
  permanent: new Set<string>(),
  downloading: new Set<string>(),
};

jest.mock("@/providers/AudioStorage", () => ({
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
  getAudioStreamUrl: async (_api: unknown, _user: string, itemId: string) => ({
    url: `https://jellyfin.example.com/Audio/${itemId}/stream`,
    sessionId: null,
    mediaSource: { Id: itemId, Container: "mp3" },
    isTranscoding: false,
  }),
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
  RunTimeTicks: 36_000_000_000,
});

beforeEach(() => {
  clearMmkv();
  mockFiles.permanent.clear();
  mockFiles.downloading.clear();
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

  test("still downloads when the server cannot tell more", async () => {
    api.mock.onGet(ITEMS).networkError();

    await downloadBook(api, "user", bookFromParts([part("p1")]));

    expect(getDownloadedBook("p1")?.book.id).toBe("p1");
    expect(mockFiles.downloading.has("p1")).toBe(true);
  });
});
