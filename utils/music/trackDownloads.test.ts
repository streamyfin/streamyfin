import { toast } from "sonner-native";
import {
  audioStorageEvents,
  cancelDownload,
  deleteTrack,
  downloadTrack,
  getStoredSize,
  isCached,
  isPermanentDownloading,
  isPermanentlyDownloaded,
} from "@/providers/AudioStorage";
import { makeApi } from "@/test-utils/jellyfinApi";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import {
  cancelAlbumDownload,
  deleteAlbumDownload,
  deleteAlbumDownloads,
  downloadSongs,
  songsDownloadError,
  trackOptionState,
} from "./trackDownloads";

jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: new (jest.requireActual("eventemitter3").EventEmitter)(),
  cancelDownload: jest.fn(),
  deleteTrack: jest.fn(async () => {}),
  downloadTrack: jest.fn(async () => {}),
  getStoredSize: jest.fn(),
  isCached: jest.fn(),
  isPermanentDownloading: jest.fn(),
  isPermanentlyDownloaded: jest.fn(),
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(),
}));

const url = "https://jellyfin.example.com/Audio/stream";
const stream = (isTranscoding: boolean) =>
  jest.mocked(getAudioStreamUrl).mockResolvedValue({
    url,
    sessionId: null,
    mediaSource: { Container: "flac" },
    isTranscoding,
  });

const songs = [
  { Id: "a", AlbumId: "one" },
  { Id: "b", AlbumId: "two" },
  { Id: "c", AlbumId: "one" },
];
const startedIds = () =>
  jest.mocked(downloadTrack).mock.calls.map(([itemId]) => itemId);

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(downloadTrack).mockImplementation(async () => {});
  jest.mocked(isPermanentDownloading).mockReturnValue(false);
  jest.mocked(isPermanentlyDownloaded).mockReturnValue(false);
});

test("a song the server sends as it is, is kept for good", async () => {
  stream(false);
  const result = await downloadSongs(makeApi(), "user-1", [
    { Id: "track-1", Name: "Song", UserData: { Key: "k", ItemId: "track-1" } },
  ]);

  expect(downloadTrack).toHaveBeenCalledWith(
    "track-1",
    url,
    expect.objectContaining({
      permanent: true,
      container: "flac",
      song: { Id: "track-1", Name: "Song" },
    }),
  );
  expect(songsDownloadError(result)).toBeNull();
});

// A transcode is made on the fly: there is no file to keep. The press went unanswered.
test("a song the server transcodes is not, and the user is told", async () => {
  stream(true);
  const result = await downloadSongs(makeApi(), "user-1", songs);

  expect(downloadTrack).not.toHaveBeenCalled();
  expect(result).toEqual({ started: 0, unavailable: 3, failed: 0 });
  expect(songsDownloadError(result)).toBe("music.download_unavailable");
});

test("one song without an answer does not stop the others", async () => {
  stream(false);
  jest.mocked(getAudioStreamUrl).mockRejectedValueOnce(new Error("timeout"));
  const result = await downloadSongs(makeApi(), "user-1", songs);

  expect(startedIds()).toEqual(["b", "c"]);
  expect(songsDownloadError(result)).toBe(
    "home.downloads.toasts.download_failed",
  );
});

test("songs here or on their way are not asked for again", async () => {
  stream(false);
  jest.mocked(isPermanentlyDownloaded).mockImplementation((id) => id === "a");
  jest.mocked(isPermanentDownloading).mockImplementation((id) => id === "b");
  await downloadSongs(makeApi(), "user-1", songs);

  expect(getAudioStreamUrl).toHaveBeenCalledTimes(1);
  expect(startedIds()).toEqual(["c"]);
});

// The songs of a list start one after the other: a cancel comes in between.
test("cancelling an album starts none of its songs any more, the others go on", async () => {
  stream(false);
  jest.mocked(downloadTrack).mockImplementation(async (itemId) => {
    if (itemId !== "a") return;
    cancelAlbumDownload({
      id: "one",
      album: {},
      songs: [],
      downloading: [],
      size: 0,
    });
  });
  await downloadSongs(makeApi(), "user-1", songs);

  expect(startedIds()).toEqual(["a", "b"]);
  // The one that was starting is stopped too.
  expect(jest.mocked(cancelDownload).mock.calls).toEqual([["a"]]);
});

test("deleting an album stops what is on its way and removes what is here", async () => {
  await deleteAlbumDownload({
    id: "one",
    album: {},
    songs: [{ Id: "a" }],
    downloading: [{ Id: "c" }],
    size: 1,
  });
  expect(jest.mocked(cancelDownload).mock.calls).toEqual([["c"]]);
  expect(jest.mocked(deleteTrack).mock.calls).toEqual([["a"]]);
});

test.each([
  ["nothing", {}, "none", false],
  ["a copy of the cache", { cached: true }, "none", true],
  ["on its way", { downloading: true }, "downloading", false],
  ["kept for good", { downloaded: true }, "downloaded", false],
] as const)(
  "%s on the phone",
  (_, storage: {
    cached?: boolean;
    downloading?: boolean;
    downloaded?: boolean;
  }, download, cached) => {
    jest.mocked(isCached).mockReturnValue(!!storage.cached);
    jest.mocked(isPermanentDownloading).mockReturnValue(!!storage.downloading);
    jest.mocked(isPermanentlyDownloaded).mockReturnValue(!!storage.downloaded);

    expect(trackOptionState({ Id: "track-1" })).toEqual({
      download,
      cached,
      hasAlbum: false,
      hasArtist: false,
    });
  },
);

test("the size of the copy on the phone", () => {
  jest.mocked(getStoredSize).mockReturnValue(1_234);
  expect(trackOptionState({ Id: "track-1" }).storedSize).toBe(1_234);
  expect(getStoredSize).toHaveBeenCalledWith("track-1");
});

test.each([
  [{ AlbumId: "a" }, true, false],
  [{ ParentId: "a" }, true, false],
  [{ ArtistItems: [{ Id: "b" }] }, false, true],
  [{ ArtistItems: [] }, false, false],
])("where %j leads", (item, hasAlbum, hasArtist) => {
  expect(trackOptionState(item)).toMatchObject({ hasAlbum, hasArtist });
});

// The ring of a song went away with its download, and nothing said why.
test("says a song's download broke off, not what the cache or a book lost", async () => {
  stream(false);
  await downloadSongs(makeApi(), "user-1", [{ Id: "a" }]);
  const fails = (permanent: boolean, kind: "song" | "audiobook") =>
    audioStorageEvents.emit("error", {
      itemId: "a",
      error: "connection lost",
      permanent,
      kind,
    });

  fails(false, "song");
  fails(true, "audiobook");
  expect(toast.error).not.toHaveBeenCalled();

  fails(true, "song");
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(jest.mocked(toast.error).mock.calls[0][0]).toBe(
    "home.downloads.toasts.download_failed",
  );
});

test("takes every listed album off the phone", async () => {
  await deleteAlbumDownloads([
    { id: "one", album: {}, songs: [{ Id: "a" }], downloading: [], size: 1 },
    {
      id: "two",
      album: {},
      songs: [{ Id: "b" }],
      downloading: [{ Id: "c" }],
      size: 1,
    },
  ]);
  expect(jest.mocked(deleteTrack).mock.calls).toEqual([["a"], ["b"]]);
  expect(jest.mocked(cancelDownload).mock.calls).toEqual([["c"]]);
});
