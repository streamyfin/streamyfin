import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { AUDIO_STORAGE_INDEX_KEY } from "@/constants/Music";
import {
  cancelDownload,
  clearPermanentDownloads,
  deleteTrack,
  downloadTrack,
  getSongDownloads,
  getUnknownSongDownloads,
  rememberSongDownloads,
} from "@/providers/AudioStorage";
import { fakeAudioDownloads } from "@/test-utils/fakeAudioDownloads";
import { fakeFiles } from "@/test-utils/fileSystem";
import { storage } from "@/utils/mmkv";
import { albumDownloads, slimSong, watchSongsDownload } from "./songDownloads";

jest.mock(
  "expo-file-system",
  () => jest.requireActual("@/test-utils/fileSystem").fileSystemModule,
);
jest.mock(
  "@/modules",
  () =>
    jest.requireActual("@/test-utils/fakeAudioDownloads").audioDownloadsModule,
);

const song = (id: string, more: BaseItemDto = {}): BaseItemDto => ({
  Id: id,
  Name: `Song ${id}`,
  AlbumId: "album",
  Album: "Golden Hour",
  AlbumArtist: "Mira Sol",
  ServerId: "server",
  ...more,
});
const start = (item: BaseItemDto) =>
  downloadTrack(item.Id ?? "", "https://jellyfin.example/stream", {
    permanent: true,
    container: "flac",
    song: item,
  });
const listed = () =>
  getSongDownloads().map(({ song: { Id }, isDownloading }) => [
    Id,
    isDownloading ? "on its way" : "here",
  ]);

afterEach(async () => {
  for (const itemId of fakeAudioDownloads.running()) cancelDownload(itemId);
  await clearPermanentDownloads();
});

describe("the songs downloaded", () => {
  // Reported on #1759: downloaded music showed nowhere.
  test("a song is listed from the moment it starts, and once it is here", async () => {
    await start(song("a"));
    expect(listed()).toEqual([["a", "on its way"]]);

    fakeAudioDownloads.complete("a");
    expect(listed()).toEqual([["a", "here"]]);
    expect(getSongDownloads()[0].song.Album).toBe("Golden Hour");
  });

  // The file went missing, the record of it stayed: the new download was
  // listed as here, with the old size and nothing to cancel it by.
  test("a song downloaded again for its lost file is on its way", async () => {
    await start(song("a"));
    fakeAudioDownloads.complete("a");
    fakeFiles.clear();
    await start(song("a"));

    expect(fakeAudioDownloads.running()).toEqual(["a"]);
    expect(listed()).toEqual([["a", "on its way"]]);
    expect(getSongDownloads()[0].size).toBe(0);
  });

  test.each([
    ["failed", async () => fakeAudioDownloads.fail("a")],
    ["was cancelled", async () => cancelDownload("a")],
    [
      "was deleted",
      async () => {
        fakeAudioDownloads.complete("a");
        await deleteTrack("a");
      },
    ],
  ])("a song that %s is listed no more", async (_what, end) => {
    await start(song("a"));
    await end();
    expect(listed()).toEqual([]);
  });

  test("a part of an audiobook is not a song", async () => {
    await downloadTrack("part", "https://jellyfin.example/stream", {
      permanent: true,
      kind: "audiobook",
    });
    expect(listed()).toEqual([]);
    fakeAudioDownloads.complete("part");
    expect(listed()).toEqual([]);
    expect(getUnknownSongDownloads()).toEqual([]);
    await deleteTrack("part");
  });

  // Songs downloaded by an older version have a file, but no name.
  test("a song of an older version is listed once the server said what it is", async () => {
    await downloadTrack("old", "https://jellyfin.example/stream", {
      permanent: true,
    });
    fakeAudioDownloads.complete("old");
    expect(listed()).toEqual([]);
    expect(getUnknownSongDownloads()).toEqual(["old"]);

    rememberSongDownloads([song("old"), song("never downloaded")]);
    expect(listed()).toEqual([["old", "here"]]);
    expect(getUnknownSongDownloads()).toEqual([]);
  });

  test("what a song is outlives the app", async () => {
    await start(song("a"));
    fakeAudioDownloads.complete("a");
    expect(storage.getString(AUDIO_STORAGE_INDEX_KEY)).toContain('"a"');

    jest.isolateModules(() => {
      const kept = new Map(
        storage.getAllKeys().map((key) => [key, storage.getString(key)]),
      );
      const fresh = require("@/utils/mmkv").storage;
      for (const [key, value] of kept) if (value) fresh.set(key, value);
      const reopened: typeof import("@/providers/AudioStorage") = require("@/providers/AudioStorage");
      expect(reopened.getSongDownloads()[0].song.Name).toBe("Song a");
    });
  });
});

describe("the songs by album", () => {
  const here = (item: BaseItemDto, storedAt = 1, size = 10) => ({
    song: item,
    isDownloading: false,
    size,
    storedAt,
  });
  const coming = (item: BaseItemDto) => ({
    song: item,
    isDownloading: true,
    size: 0,
    storedAt: 0,
  });

  test("an album holds its songs in its order, by disc", () => {
    const [album] = albumDownloads(
      [
        here(song("d2t1", { ParentIndexNumber: 2, IndexNumber: 1 })),
        here(song("d1t2", { ParentIndexNumber: 1, IndexNumber: 2 })),
        here(song("d1t1", { ParentIndexNumber: 1, IndexNumber: 1 })),
        coming(song("d2t2", { ParentIndexNumber: 2, IndexNumber: 2 })),
      ],
      "server",
    );
    expect(album.songs.map(({ Id }) => Id)).toEqual(["d1t1", "d1t2", "d2t1"]);
    expect(album.downloading.map(({ Id }) => Id)).toEqual(["d2t2"]);
    expect(album.size).toBe(30);
    expect(album.album).toMatchObject({
      Id: "album",
      Name: "Golden Hour",
      AlbumArtist: "Mira Sol",
    });
  });

  test("the album added to last comes first", () => {
    const albums = albumDownloads(
      [
        here(song("a", { AlbumId: "old", Album: "Old" }), 1),
        here(song("b", { AlbumId: "new", Album: "New" }), 3),
        here(song("c", { AlbumId: "old", Album: "Old" }), 2),
      ],
      "server",
    );
    expect(albums.map(({ album }) => album.Name)).toEqual(["New", "Old"]);
  });

  test("songs without an album each stand alone, under their own name", () => {
    const albums = albumDownloads(
      [
        here(song("a", { AlbumId: undefined, Album: undefined })),
        here(song("b", { AlbumId: undefined, Album: undefined })),
      ],
      "server",
    );
    expect(albums.map(({ id, album }) => [id, album.Name])).toEqual([
      ["a", "Song a"],
      ["b", "Song b"],
    ]);
  });

  test("songs of another server stay out", () => {
    const other = here(song("a", { ServerId: "other" }));
    expect(albumDownloads([other], "server")).toEqual([]);
    expect(albumDownloads([other], null)).toHaveLength(1);
  });
});

test("a kept song has what a list needs, not the play state or the file", () => {
  const kept = slimSong(
    song("a", {
      UserData: { Played: true, Key: "k", ItemId: "a" },
      MediaSources: [{ Id: "source" }],
      RunTimeTicks: 5,
      IndexNumber: 0,
    }),
  );
  expect(kept).toMatchObject({ Id: "a", RunTimeTicks: 5, IndexNumber: 0 });
  expect(kept).not.toHaveProperty("UserData");
  expect(kept).not.toHaveProperty("MediaSources");
});

describe("following the download of songs", () => {
  test("says how far all of them are together", async () => {
    const watched = watchSongsDownload(["a", "b"]);
    const listener = jest.fn();
    const stop = watched.subscribe(listener);
    expect(watched.getSnapshot()).toEqual({
      isDownloaded: false,
      isDownloading: false,
      hasMissing: true,
      downloadedCount: 0,
      percent: 0,
    });

    await start(song("a"));
    expect(watched.getSnapshot()).toMatchObject({ isDownloading: true });

    fakeAudioDownloads.progress("a", 0.5);
    expect(watched.getSnapshot().percent).toBe(25);

    fakeAudioDownloads.complete("a");
    expect(watched.getSnapshot()).toEqual({
      isDownloaded: false,
      isDownloading: false,
      hasMissing: true,
      downloadedCount: 1,
      percent: 50,
    });

    await start(song("b"));
    fakeAudioDownloads.complete("b");
    expect(watched.getSnapshot()).toMatchObject({
      isDownloaded: true,
      percent: 100,
    });

    await deleteTrack("a");
    expect(watched.getSnapshot()).toMatchObject({ isDownloaded: false });
    stop();
  });

  test("a screen opened meanwhile knows how far the song is", async () => {
    await start(song("a"));
    fakeAudioDownloads.progress("a", 0.4);
    expect(watchSongsDownload(["a"]).getSnapshot()).toMatchObject({
      isDownloading: true,
      percent: 40,
    });
  });

  // All the bytes are here before the file is: it is not downloaded yet.
  test("a song is not done before its file is there", async () => {
    await start(song("a"));
    fakeAudioDownloads.progress("a", 1);
    expect(watchSongsDownload(["a"]).getSnapshot()).toMatchObject({
      isDownloaded: false,
      isDownloading: true,
      percent: 99,
    });
  });

  test("says nothing of other songs, nor of a step too small to show", async () => {
    await start(song("a"));
    await start(song("b"));
    fakeAudioDownloads.progress("a", 0.5);
    const watched = watchSongsDownload(["a"]);
    const listener = jest.fn();
    const stop = watched.subscribe(listener);

    fakeAudioDownloads.progress("a", 0.502);
    fakeAudioDownloads.progress("b", 0.9);
    expect(listener).not.toHaveBeenCalled();

    fakeAudioDownloads.progress("a", 0.51);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  test("a failed song is neither on its way nor here", async () => {
    await start(song("a"));
    const watched = watchSongsDownload(["a"]);
    const stop = watched.subscribe(() => {});
    fakeAudioDownloads.fail("a");
    expect(watched.getSnapshot()).toMatchObject({
      isDownloaded: false,
      isDownloading: false,
      percent: 0,
    });
    stop();
  });

  // React subscribes a moment after it first reads: what ended in between was
  // heard by nobody, and the ring stayed where it was.
  test("knows of a song that arrived before anyone listened", async () => {
    await start(song("a"));
    const watched = watchSongsDownload(["a"]);
    fakeAudioDownloads.complete("a");
    const listener = jest.fn();
    const stop = watched.subscribe(listener);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(watched.getSnapshot()).toMatchObject({
      isDownloaded: true,
      percent: 100,
    });
    stop();
  });

  test("no song at all is not a finished download", () => {
    expect(watchSongsDownload([]).getSnapshot().isDownloaded).toBe(false);
  });
});
