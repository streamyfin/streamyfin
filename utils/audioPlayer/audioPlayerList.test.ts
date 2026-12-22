import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import type { SessionEntry } from "@/services/audio/output";
import {
  listWindow,
  PLAYLIST_NEW_ID,
  playlistList,
  queueList,
} from "./audioPlayerList";

/** The key and its values, so a case reads both. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

const track = (index: number): BaseItemDto => ({
  Id: `item-${index}`,
  Name: `Track ${index}`,
  Artists: ["A", "B"],
});

const queue = (
  count: number,
  item: (index: number) => BaseItemDto = track,
): SessionEntry[] =>
  Array.from({ length: count }, (_, index) => ({
    key: `key-${index}`,
    item: item(index),
  }));

const listed = (args: Partial<Parameters<typeof queueList>[0]> = {}) =>
  queueList({
    entries: queue(11),
    index: 0,
    editable: true,
    around: null,
    imageUri: (item) => `https://server.example/${item.Id}`,
    t,
    ...args,
  });

describe("listWindow", () => {
  it.each([
    [11, 0, { offset: 0, count: 11 }],
    [5000, 0, { offset: 0, count: 400 }],
    [5000, 2500, { offset: 2300, count: 400 }],
    [5000, 4999, { offset: 4600, count: 400 }],
    [0, 0, { offset: 0, count: 0 }],
  ])("of %i rows around %i", (total, around, window) => {
    expect(listWindow(total, around, 400)).toEqual(window);
  });
});

describe("queueList", () => {
  it("lists the queue under its title", () => {
    const { rows, ...list } = listed();

    expect(list).toEqual({
      id: "queue",
      title: "music.queue",
      caption: 'music.queue_track_count {"count":11}',
      note: null,
      emptyText: "music.queue_empty",
      editable: true,
      currentId: "key-0",
      currentLabel: "music.now_playing",
      nextLabel: "music.up_next",
      offset: 0,
      first: 0,
      total: 11,
    });
    expect(rows).toHaveLength(11);
    expect(rows[3]).toEqual({
      id: "key-3",
      title: "Track 3",
      subtitle: "A, B",
      imageUri: "https://server.example/item-3",
    });
  });

  it.each<[string, BaseItemDto, string | undefined]>([
    ["no artist, its album's", { Artists: [], AlbumArtist: "C" }, "C"],
    ["neither", {}, undefined],
  ])("names a track with %s", (_, item, subtitle) => {
    const { rows } = listed({ entries: queue(1, () => item) });

    expect(rows[0].subtitle).toBe(subtitle);
  });

  it("says why a TV's queue cannot be edited", () => {
    expect(listed({ editable: false })).toMatchObject({
      editable: false,
      note: "music.queue_read_only_on_tv",
    });
  });

  it("starts on the track playing, in the whole queue's indexes", () => {
    const list = listed({ index: 3 });

    expect(list).toMatchObject({
      caption: 'music.queue_track_count {"count":8}',
      currentId: "key-3",
      offset: 3,
      first: 3,
      total: 11,
    });
    expect(list.rows.map(({ id }) => id)).toEqual(
      queue(11)
        .slice(3)
        .map(({ key }) => key),
    );
  });

  it("lists the last track alone, whatever repeats after it", () => {
    expect(listed({ index: 10 }).rows.map(({ id }) => id)).toEqual(["key-10"]);
  });

  it.each([
    ["on the track playing", null, 2500],
    ["around the row asked for", 2865, 2665],
    ["never before the track playing", 2520, 2500],
  ])("opens its window %s", (_, around, offset) => {
    const list = listed({ entries: queue(5000), index: 2500, around });

    expect(list).toMatchObject({ offset, first: 2500, total: 5000 });
    expect(list.rows).toHaveLength(400);
    expect(list.rows[0].id).toBe(`key-${offset}`);
  });

  it("has no row and no current one when nothing is queued", () => {
    expect(listed({ entries: [] })).toMatchObject({
      rows: [],
      caption: null,
      currentId: null,
      offset: 0,
      total: 0,
    });
  });
});

describe("playlistList", () => {
  const playlists: BaseItemDto[] = [
    { Id: "p1", Name: "Calm", ChildCount: 12 },
    { Id: "p2", Name: "Road trip", ChildCount: 3 },
  ];
  const shown = (args: Partial<Parameters<typeof playlistList>[0]> = {}) =>
    playlistList({
      playlists,
      naming: null,
      added: null,
      error: null,
      imageUri: (item) => `https://server.example/${item.Id}`,
      t,
      ...args,
    });
  const createNew = {
    id: PLAYLIST_NEW_ID,
    title: "music.playlists.create_new",
  };

  it("lists the playlists under the way to make one", () => {
    expect(shown()).toEqual({
      id: "playlists",
      title: "music.track_options.add_to_playlist",
      caption: null,
      note: null,
      emptyText: "music.no_playlists",
      editable: false,
      currentId: null,
      currentLabel: null,
      nextLabel: null,
      offset: 0,
      total: 2,
      action: createNew,
      error: null,
      rows: [
        {
          id: "p1",
          title: "Calm",
          subtitle: "12 music.tabs.tracks",
          imageUri: "https://server.example/p1",
        },
        {
          id: "p2",
          title: "Road trip",
          subtitle: "3 music.tabs.tracks",
          imageUri: "https://server.example/p2",
        },
      ],
    });
  });

  it("offers to make one when there is none", () => {
    expect(shown({ playlists: [] })).toMatchObject({
      rows: [],
      total: 0,
      action: createNew,
    });
  });

  it("checks the playlist the track was just added to", () => {
    expect(shown({ added: "p2" }).rows.map(({ check }) => check)).toEqual([
      undefined,
      'music.playlists.added_to {"name":"Road trip"}',
    ]);
  });

  it("says why the last add failed, over rows that stay", () => {
    const list = shown({ error: "boom" });

    expect(list.error).toBe("boom");
    expect(list.rows).toHaveLength(2);
  });

  it.each([
    { value: "Song", error: null, busy: false },
    { value: "Song", error: "boom", busy: true },
  ])("asks for a name: %j", (naming) => {
    expect(shown({ naming }).prompt).toEqual({
      title: "music.playlists.create_playlist",
      placeholder: "music.playlists.enter_name",
      confirm: "music.playlists.create",
      cancel: "common.back",
      ...naming,
    });
  });
});
