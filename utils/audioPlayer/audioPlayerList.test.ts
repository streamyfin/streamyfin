import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import type { SessionEntry } from "@/services/audio/output";
import type { Audiobook, AudiobookChapter } from "@/utils/audiobooks/books";
import {
  bookmarkList,
  bookTabs,
  chapterList,
  listWindow,
  PLAYLIST_NEW_ID,
  playlistList,
  queueList,
  upNextList,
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
      status: "success",
      naming: null,
      add: null,
      error: null,
      imageUri: (item) => `https://server.example/${item.Id}`,
      t,
      ...args,
    });
  const createNew = {
    id: PLAYLIST_NEW_ID,
    title: "music.playlists.create_new",
  };

  // Said while they loaded, or once they had failed to, it was wrong.
  it.each([
    ["pending", "common.loading"],
    ["error", "common.something_went_wrong"],
    ["success", "music.no_playlists"],
  ] as const)("says what an empty list is: %s", (status, said) => {
    expect(shown({ playlists: [], status }).emptyText).toBe(said);
  });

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
    const add = { id: "p2", state: "added" } as const;

    expect(shown({ add }).rows.map(({ check }) => check)).toEqual([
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
    [{ value: "Song", error: "boom", busy: false }, null],
    [{ value: "Song", error: null, busy: true }, "common.loading"],
  ])("asks for a name: %j", (naming, busy) => {
    expect(shown({ naming }).prompt).toEqual({
      title: "music.playlists.create_playlist",
      placeholder: "music.playlists.enter_name",
      confirm: "music.playlists.create",
      cancel: "common.back",
      ...naming,
      busy,
    });
  });
});

const TABS = [
  { id: "chapters", title: "chapters.title" },
  { id: "bookmarks", title: "audiobooks.bookmarks" },
  { id: "upNext", title: "audiobooks.up_next" },
];

const CHAPTER_SEC = 600;

/** Chapters of ten minutes, "Chapter A" first; those in `untitled` have no name of their own. */
const chaptersOf = (
  count: number,
  untitled: number[] = [],
): AudiobookChapter[] =>
  Array.from({ length: count }, (_, index) => ({
    title: untitled.includes(index)
      ? ""
      : `Chapter ${String.fromCharCode(65 + (index % 26))}`,
    start: index * CHAPTER_SEC,
    end: (index + 1) * CHAPTER_SEC,
    partIndex: 0,
  }));

describe("bookTabs", () => {
  it("names the book's three lists, in their order", () => {
    expect(bookTabs(t)).toEqual(TABS);
  });
});

describe("chapterList", () => {
  const chapters = (args: Partial<Parameters<typeof chapterList>[0]> = {}) =>
    chapterList({
      chapters: chaptersOf(12),
      chapterIndex: 5,
      bookDurationSec: 12 * CHAPTER_SEC,
      around: null,
      t,
      ...args,
    });

  it("lists the book's chapters under its tabs", () => {
    const { rows, ...list } = chapters();

    expect(list).toEqual({
      id: "chapters",
      title: "chapters.title",
      tabs: TABS,
      caption:
        'audiobooks.chapter_count_length {"count":12,"length":"audiobooks.length_hours {\\"hours\\":2,\\"minutes\\":0}"}',
      note: null,
      emptyText: "",
      editable: false,
      showsProgress: true,
      currentId: "5",
      currentLabel: null,
      nextLabel: null,
      offset: 0,
      total: 12,
    });
    expect(rows).toHaveLength(12);
    expect(rows[5]).toEqual({
      id: "5",
      number: "6",
      title: "Chapter F",
      trailing: 'audiobooks.length_minutes {"minutes":10}',
    });
  });

  it("has no current row before a chapter plays", () => {
    expect(chapters({ chapterIndex: -1 }).currentId).toBeNull();
  });

  it("numbers a chapter without a name", () => {
    const { rows } = chapters({ chapters: chaptersOf(12, [2]) });

    expect(rows[2].title).toBe('chapters.chapter_number {"number":3}');
  });

  it.each([
    ["on the chapter playing", null, 300],
    ["around the row asked for", 700, 500],
  ])("opens its window %s", (_, around, offset) => {
    const list = chapters({
      chapters: chaptersOf(1000),
      chapterIndex: 500,
      around,
    });

    expect(list).toMatchObject({ offset, total: 1000, currentId: "500" });
    expect(list.rows).toHaveLength(400);
    expect(list.rows[0]).toMatchObject({
      id: `${offset}`,
      number: `${offset + 1}`,
    });
  });
});

describe("bookmarkList", () => {
  const listAt = (
    positions: number[],
    chapters: AudiobookChapter[] = chaptersOf(12, [2]),
  ) =>
    bookmarkList({
      bookmarks: positions.map((position, index) => ({
        id: `mark-${index}`,
        position,
        createdAt: index,
        chapterTitle: "The name kept in the bookmark",
      })),
      chapters,
      t,
    });

  it("lists the bookmarks under a row that adds one", () => {
    const { rows, ...list } = listAt([252, 2980, 3125]);

    expect(list).toEqual({
      id: "bookmarks",
      title: "audiobooks.bookmarks",
      tabs: TABS,
      caption: 'audiobooks.bookmark_count {"count":3}',
      note: null,
      emptyTitle: "audiobooks.no_bookmarks",
      emptyText: "audiobooks.no_bookmarks_hint",
      editable: true,
      reorder: false,
      currentId: null,
      currentLabel: null,
      nextLabel: null,
      offset: 0,
      total: 3,
      action: {
        id: "bookmark.add",
        title: "audiobooks.add_bookmark",
        showsPosition: true,
      },
    });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      id: "mark-0",
      icon: "bookmark",
      title: "Chapter A",
      subtitle: 'audiobooks.bookmark_into_chapter {"time":"4:12","number":1}',
    });
  });

  it.each([
    ["in its chapter", 3125, "Chapter F", "2:05", 6],
    [
      "in a chapter without a name",
      1230,
      'chapters.chapter_number {"number":3}',
      "0:30",
      3,
    ],
    // The player rounds a seek to a hair before the chapter's start.
    ["a hair before a chapter", 599.9, "Chapter B", "0:00", 2],
  ])("places a bookmark %s", (_, position, title, time, number) => {
    expect(listAt([position]).rows[0]).toMatchObject({
      title,
      subtitle: `audiobooks.bookmark_into_chapter ${JSON.stringify({ time, number })}`,
    });
  });

  it("places it in the book when the book is one chapter", () => {
    const [row] = listAt([252], chaptersOf(1)).rows;

    expect(row.title).toBe("4:12");
    expect(row.subtitle).toBeUndefined();
  });

  it("keeps the row that adds one when there is none", () => {
    const { rows, caption, action } = listAt([]);

    expect(rows).toEqual([]);
    expect(caption).toBeNull();
    expect(action?.id).toBe("bookmark.add");
  });
});

describe("upNextList", () => {
  const book = (id: string, authors: string[] = ["A", "B"]): Audiobook => ({
    id,
    title: `Book ${id}`,
    authors,
    narrators: [],
    imageItemId: null,
    folderId: null,
    parts: [],
  });
  const upNext = (queue: Audiobook[]) =>
    upNextList({
      book: book("playing"),
      queue,
      imageUri: ({ id }) => `https://server.example/${id}`,
      t,
    });

  it("lists the book playing, then those waiting", () => {
    const { rows, ...list } = upNext([book("1"), book("2", [])]);

    expect(list).toEqual({
      id: "upNext",
      title: "audiobooks.up_next",
      tabs: TABS,
      caption: 'audiobooks.book_count {"count":2}',
      note: null,
      emptyText: "",
      editable: true,
      currentId: "playing",
      currentLabel: "audiobooks.now_playing",
      nextLabel: "audiobooks.up_next",
      offset: 0,
      total: 3,
    });
    expect(rows).toEqual([
      {
        id: "playing",
        title: "Book playing",
        subtitle: "A, B",
        imageUri: "https://server.example/playing",
      },
      {
        id: "1",
        title: "Book 1",
        subtitle: "A, B",
        imageUri: "https://server.example/1",
      },
      {
        id: "2",
        title: "Book 2",
        subtitle: undefined,
        imageUri: "https://server.example/2",
      },
    ]);
  });

  it("says how to add a book when none waits", () => {
    expect(upNext([])).toMatchObject({
      rows: [{ id: "playing" }],
      caption: null,
      note: "audiobooks.queue_empty",
      total: 1,
    });
  });
});
