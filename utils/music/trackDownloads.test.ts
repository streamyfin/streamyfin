import { toast } from "sonner-native";
import {
  audioStorageEvents,
  cancelDownload,
  deleteTrack,
  downloadTrack,
  getSongDownloads,
  getStoredSize,
  getUnknownSongDownloads,
  isCached,
  isPermanentDownloading,
  isPermanentlyDownloaded,
} from "@/providers/AudioStorage";
import { makeApi } from "@/test-utils/jellyfinApi";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import {
  cancelAlbumDownload,
  deleteAlbumDownload,
  deleteAllMusic,
  downloadSongs,
  songsDownloadError,
  trackOptionState,
  unknownSongBytes,
} from "./trackDownloads";

jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: new (jest.requireActual("eventemitter3").EventEmitter)(),
  cancelDownload: jest.fn(),
  deleteTrack: jest.fn(async () => {}),
  downloadTrack: jest.fn(async () => true),
  getSongDownloads: jest.fn(() => []),
  getStoredSize: jest.fn(),
  getUnknownSongDownloads: jest.fn(() => []),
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
/** What the storage lists when it is asked: `[id, album, on its way]`. */
const stores = (...listed: [string, string, boolean?][]) =>
  jest.mocked(getSongDownloads).mockReturnValue(
    listed.map(([Id, AlbumId, isDownloading = false]) => ({
      song: { Id, AlbumId },
      isDownloading,
      size: 1,
      storedAt: 0,
    })),
  );
const album = (id: string) => ({
  id,
  album: {},
  songs: [],
  downloading: [],
  size: 0,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(downloadTrack).mockImplementation(async () => true);
  jest.mocked(getSongDownloads).mockReturnValue([]);
  jest.mocked(getUnknownSongDownloads).mockReturnValue([]);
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
    if (itemId === "a") cancelAlbumDownload(album("one"));
    return true;
  });
  await downloadSongs(makeApi(), "user-1", songs);

  expect(startedIds()).toEqual(["a", "b"]);
  // The one that was starting is stopped too.
  expect(jest.mocked(cancelDownload).mock.calls).toEqual([["a"]]);
});

// The phone can refuse a download before it has a task: no event follows.
test("a song the phone does not start counts as failed", async () => {
  stream(false);
  jest.mocked(downloadTrack).mockImplementation(async (id) => id !== "b");
  const result = await downloadSongs(makeApi(), "user-1", songs);

  expect(result).toEqual({ started: 2, unavailable: 0, failed: 1 });
  expect(songsDownloadError(result)).toBe(
    "home.downloads.toasts.download_failed",
  );
});

test("deleting an album stops what is on its way and removes what is here", async () => {
  stores(["a", "one"], ["b", "two"], ["c", "one", true]);
  await deleteAlbumDownload(album("one"));
  expect(jest.mocked(cancelDownload).mock.calls).toEqual([["c"]]);
  expect(jest.mocked(deleteTrack).mock.calls).toEqual([["a"], ["c"]]);
});

// The question is answered a while after the album was read: "c" was on its
// way then, and survived the delete.
test("deletes the songs that arrived while the question was open", async () => {
  stores(["a", "one"], ["c", "one"]);
  await deleteAlbumDownload({
    ...album("one"),
    songs: [{ Id: "a" }],
    downloading: [{ Id: "c" }],
  });
  expect(jest.mocked(deleteTrack).mock.calls).toEqual([["a"], ["c"]]);
});

test("leaves the album of the same id on another server", async () => {
  jest.mocked(getSongDownloads).mockReturnValue([
    {
      song: { Id: "a", AlbumId: "one", ServerId: "here" },
      isDownloading: false,
      size: 1,
      storedAt: 0,
    },
    {
      song: { Id: "z", AlbumId: "one", ServerId: "elsewhere" },
      isDownloading: false,
      size: 1,
      storedAt: 0,
    },
  ]);
  await deleteAlbumDownload({ ...album("one"), album: { ServerId: "here" } });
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

// The total on the downloads screen said 0 Bytes with only such songs there.
test("the songs nothing is known of count by what they take", () => {
  jest.mocked(getUnknownSongDownloads).mockReturnValue(["old", "older"]);
  jest
    .mocked(getStoredSize)
    .mockImplementation((id) => (id === "old" ? 1_000 : undefined));
  expect(unknownSongBytes()).toBe(1_000);
});

describe("deleting all the music", () => {
  test("takes every album off the phone, with what is on its way", async () => {
    stores(["a", "one"], ["b", "two"], ["c", "two", true]);
    await deleteAllMusic(undefined);
    expect(jest.mocked(cancelDownload).mock.calls).toEqual([["c"]]);
    expect(jest.mocked(deleteTrack).mock.calls).toEqual([["a"], ["b"], ["c"]]);
  });

  // Downloaded before the app kept what a song is, and the server never said:
  // on no album's card, the button was the only way to them.
  test("takes the songs nothing is known of too", async () => {
    stores(["a", "one"]);
    jest.mocked(getUnknownSongDownloads).mockReturnValue(["old"]);
    await deleteAllMusic(undefined);
    expect(jest.mocked(deleteTrack).mock.calls).toEqual([["a"], ["old"]]);
  });

  // An album waiting for its first stream has no song on its way yet.
  test("starts none of the songs that were about to", async () => {
    stream(false);
    let answer = () => {};
    jest.mocked(getAudioStreamUrl).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({
              url,
              sessionId: null,
              mediaSource: { Container: "flac" },
              isTranscoding: false,
            });
        }),
    );
    const starting = downloadSongs(makeApi(), "user-1", songs);
    await deleteAllMusic(undefined);
    answer();

    expect(await starting).toEqual({ started: 0, unavailable: 0, failed: 0 });
    expect(downloadTrack).not.toHaveBeenCalled();
  });
});
