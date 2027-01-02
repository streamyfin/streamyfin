import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import type { AudioPlayerPresentConfig } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { AudioSessionSnapshot } from "@/services/audio/AudioSession";
import type { OutputFeatures } from "@/services/audio/output";
import {
  BOOK_SEC,
  makeAudiobook,
  makeAudiobookPlayer,
  makeBookmark,
  placeAt,
  tenMinuteChapters,
} from "@/test-utils/audiobooks";
import { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";
import en from "@/translations/en.json";
import { defaultValues } from "@/utils/atoms/settings";
import {
  SLEEP_TIMER_OFF,
  type SleepTimer,
} from "@/utils/audiobooks/sleepTimer";
import { BOOKMARK_ADD_ID } from "./audioPlayerList";
import {
  type AudioPlayerBookInput,
  type AudioPlayerConfigInput,
  type AudioPlayerScreenState,
  buildAudioPlayerConfig,
  NOTHING_OPEN,
  nextRepeat,
} from "./buildAudioPlayerConfig";

jest.mock("@/providers/AudioStorage", () => ({}));

const t = ((key: string) => key) as unknown as TFunction;

/** The key and its values, so a case reads both. */
const withValues = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

/** The English sentence of a key, undefined when it has none. */
const english = ((key: string) =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      en,
    )) as unknown as TFunction;

const track = (index: number): BaseItemDto => ({
  Id: `item-${index}`,
  Name: `Track ${index}`,
  Artists: ["A", "B"],
  AlbumId: "album-1",
  AlbumPrimaryImageTag: "tag-1",
});

const allFeatures: OutputFeatures = {
  rate: { min: 0.5, max: 3 },
  queueEdit: true,
  sleepTimer: true,
};
const entries = [0, 1, 2].map((index) => ({
  key: `key-${index}`,
  item: track(index),
}));

/** Three tracks on the phone, the second playing, everything allowed. */
const playing: AudioSessionSnapshot = {
  kind: "music",
  entries,
  originalEntries: entries,
  index: 1,
  repeat: "off",
  shuffled: false,
  state: "playing",
  playWhenReady: true,
  loadingKey: null,
  durationSeconds: 215,
  rate: 1,
  sleepTimer: { mode: "off", remainingMs: null },
  output: "phone",
  live: true,
  features: allFeatures,
  media: {
    "key-1": {
      playSessionId: "session-1",
      url: "https://server.example/audio",
      isTranscoding: false,
      mediaSource: { Id: "source-1", Size: 80_613_376 },
    },
  },
};

const input = (
  snapshot: Partial<AudioSessionSnapshot> = {},
  overrides: Partial<AudioPlayerConfigInput> = {},
): AudioPlayerConfigInput => ({
  snapshot: { ...playing, ...snapshot },
  positionSec: 42,
  favorite: false,
  sleepTimer: SLEEP_TIMER_OFF,
  tint: null,
  tvName: null,
  reconnecting: false,
  place: "fullScreen",
  closesToPanel: false,
  screen: NOTHING_OPEN,
  trackOptions: {
    download: "none",
    cached: false,
    hasAlbum: false,
    hasArtist: false,
  },
  playlists: [
    { Id: "p1", Name: "Calm", ChildCount: 12 },
    { Id: "p2", Name: "Road trip", ChildCount: 3 },
  ],
  playlistsStatus: "success",
  book: null,
  api: makeApi(),
  settings: defaultValues,
  t,
  ...overrides,
});

const build = (...args: Parameters<typeof input>): AudioPlayerPresentConfig => {
  const config = buildAudioPlayerConfig(input(...args));
  if (!config) throw new Error("Nothing to show");
  return config;
};

const onTv: Partial<AudioSessionSnapshot> = {
  output: "cast",
  features: { rate: null, queueEdit: false, sleepTimer: false },
};
/** 28 min 10 s left of half an hour. */
const running: SleepTimer = {
  mode: "duration",
  totalMs: 30 * 60_000,
  remainingMs: 28 * 60_000 + 10_000,
};
const queueOpen = { ...NOTHING_OPEN, list: { id: "queue", around: null } };
const technicalOpen = { ...NOTHING_OPEN, technicalOpen: true };
const described: BaseItemDto = {
  MediaSources: [
    { MediaStreams: [{ Type: "Audio", Codec: "mp3" }] },
    { Size: 80_613_376, MediaStreams: [{ Type: "Audio", Codec: "flac" }] },
  ],
};

const sleepLines = (config: AudioPlayerPresentConfig) =>
  (config.menu ?? []).filter(({ id }) => id.startsWith("sleep."));

test("the track playing, as the session has it", () => {
  const config = build();

  expect(config).toMatchObject({
    kind: "music",
    metadata: { itemId: "item-1", title: "Track 1", subtitle: "A, B" },
    playing: true,
    loading: false,
    positionSec: 42,
    durationSec: 215,
    rate: 1,
    shuffled: false,
    repeat: "off",
    favorite: false,
    sleepTimerLabel: null,
    sleepTimerSpoken: null,
    outputName: null,
    reconnecting: false,
    tint: null,
    list: null,
  });
  expect(config.metadata.artworkUri).toContain("/Items/album-1/Images/Primary");
  expect(config).not.toHaveProperty("technicalLines");
  expect(config).not.toHaveProperty("imageHeaders");
  expect(sleepLines(config)).not.toHaveLength(0);
});

it.each<
  [
    string,
    Parameters<typeof input>,
    (config: AudioPlayerPresentConfig) => unknown,
    unknown,
  ]
>([
  [
    "a track still loading waits",
    [{ loadingKey: "key-1" }],
    (config) => config.loading,
    true,
  ],
  [
    "a track short of data waits",
    [{ state: "buffering" }],
    (config) => config.loading,
    true,
  ],
  [
    "a paused track short of data does not",
    [{ state: "buffering", playWhenReady: false }],
    (config) => config.loading,
    false,
  ],
  [
    "the last track has no next",
    [{ index: 2 }],
    (config) => config.capabilities.canGoNext,
    false,
  ],
  [
    "the last track goes on to the first with repeat all",
    [{ index: 2, repeat: "all" }],
    (config) => config.capabilities.canGoNext,
    true,
  ],
  [
    "a TV that edits nothing says its name and drops what it cannot do",
    [onTv, { tvName: "Living Room", sleepTimer: running }],
    (config) => [
      config.outputName,
      config.capabilities.shuffleEnabled,
      config.sleepTimerLabel,
      config.sleepTimerSpoken,
      sleepLines(config),
    ],
    ["Living Room", false, null, null, []],
  ],
  [
    "a TV coming back waits",
    [onTv, { reconnecting: true }],
    (config) => config.reconnecting,
    true,
  ],
  [
    "the phone does not wait for a TV, nor names it",
    [{}, { reconnecting: true, tvName: "Living Room" }],
    (config) => [config.reconnecting, config.outputName],
    [false, null],
  ],
  [
    "a timer running shows what is left of it and checks its line",
    [{}, { sleepTimer: running }],
    (config) => [
      config.sleepTimerLabel,
      config.sleepTimerSpoken,
      sleepLines(config)
        .filter(({ checked }) => checked)
        .map(({ id }) => id),
    ],
    ["28:10", "audiobooks.sleep.minutes", ["sleep.30"]],
  ],
  [
    "a favorite is one",
    [{}, { favorite: true }],
    (config) => config.favorite,
    true,
  ],
  [
    "the technical info open lists the file playing",
    [{}, { screen: technicalOpen }],
    (config) => config.technicalLines?.map(({ label }) => label),
    ["player.technical_info.size", "player.technical_info.play_method"],
  ],
  [
    "the technical info open is empty until the server has described the file",
    [{ media: {} }, { screen: technicalOpen }],
    (config) => config.technicalLines,
    [],
  ],
  [
    "the skips and the haptics follow the settings",
    [
      {},
      {
        settings: {
          ...defaultValues,
          rewindSkipTime: 7,
          forwardSkipTime: 21,
          disableHapticFeedback: true,
        },
      },
    ],
    ({ ui }) => [ui.seekBackwardSec, ui.seekForwardSec, ui.hapticsEnabled],
    [7, 21, false],
  ],
])("%s", (_, args, read, expected) => {
  expect(read(build(...args))).toEqual(expected);
});

// The queue starts at the track playing: what played before is not listed.
test("the queue open lists the track playing, then what comes after it", () => {
  const { list } = build({}, { screen: queueOpen });

  expect(list).toMatchObject({
    id: "queue",
    editable: true,
    currentId: "key-1",
    offset: 1,
    first: 1,
    total: 3,
  });
  expect(list?.rows.map(({ id }) => id)).toEqual(["key-1", "key-2"]);
  expect(list?.rows[0].imageUri).toContain("/Items/album-1/Images/Primary");
});

test("a list this screen does not know shows none", () => {
  const screen = { ...NOTHING_OPEN, list: { id: "chapters", around: null } };

  expect(build({}, { screen }).list).toBeNull();
});

test("the track's options come before the timer's lines", () => {
  const groups = (build().menu ?? []).map(({ group }) => group);

  expect(groups[0]).toBe("more");
  expect(groups.lastIndexOf("more")).toBeLessThan(groups.indexOf("sleepTimer"));
});

describe("the playlists open", () => {
  const list = (screen: Partial<AudioPlayerScreenState>) =>
    build(
      {},
      {
        screen: {
          ...NOTHING_OPEN,
          list: { id: "playlists", around: null },
          playlistTrack: { id: "item-0", title: "Song" },
          ...screen,
        },
      },
    ).list;
  const marks = (screen: Partial<AudioPlayerScreenState>) =>
    list(screen)?.rows.map(({ busy, check }) => ({ busy, check }));

  test("the rows", () => {
    expect(list({})).toMatchObject({ id: "playlists", total: 2, error: null });
    expect(list({})).not.toHaveProperty("prompt");
  });

  // The track playing may have changed since the panel opened.
  test("the name field starts from the track they were opened on", () => {
    expect(
      list({ playlistName: { error: null, busy: false } })?.prompt?.value,
    ).toBe("Song");
  });

  test.each([
    ["sending", { busy: "common.loading" }],
    ["added", { check: "music.playlists.added_to" }],
  ] as const)("an add %s marks its row alone", (state, mark) => {
    expect(marks({ playlistAdd: { id: "p2", state } })).toEqual([{}, mark]);
  });

  test("an add that failed", () => {
    expect(list({ playlistError: "boom" })?.error).toBe("boom");
  });
});

test("a track without an artist names its album's", () => {
  const item = { Id: "item-1", Name: "Track 1", AlbumArtist: "C" };
  const { metadata } = build({ index: 0, entries: [{ key: "key-1", item }] });

  expect(metadata).toMatchObject({ subtitle: "C" });
  expect(metadata.artworkUri).toBeUndefined();
});

test("each of the screen's own buttons is named by a sentence", () => {
  const { strings } = build({}, { t: english }).ui;

  expect(strings).toMatchObject({
    shuffle: "Shuffle",
    repeatOff: "Repeat off",
    repeatAll: "Repeat all",
    repeatOne: "Repeat one",
    favorite: "Add to favorites",
    unfavorite: "Remove from favorites",
    queue: "Queue",
    more: "More",
    previousTrack: "Previous track",
    nextTrack: "Next track",
    listRemove: "Remove from queue",
    listMove: "Reorder",
    listPlaying: "Now playing",
  });
});

it.each<[string, Partial<AudioSessionSnapshot>]>([
  ["an empty session", { kind: null, entries: [], index: 0 }],
  ["a book no player holds", { kind: "book" }],
])("%s has nothing to show here", (_, snapshot) => {
  expect(buildAudioPlayerConfig(input(snapshot))).toBeNull();
});

it.each([
  ["off", "all"],
  ["all", "one"],
  ["one", "off"],
] as const)("repeat goes from %s to %s", (mode, next) => {
  expect(nextRepeat(mode)).toBe(next);
});

// No server describes a file kept on the phone, and it may have been replaced on the server since.
test.each<[string, BaseItemDto, number | undefined, [string, string][]]>([
  [
    "its size and how it plays",
    {},
    80_613_376,
    [
      ["size", "76.88 MB"],
      ["play_method", "player.technical_info.direct_play"],
    ],
  ],
  [
    "all its track says of it, when that is the same file",
    described,
    80_613_376,
    [
      ["audio_codec", "FLAC"],
      ["size", "76.88 MB"],
      ["play_method", "player.technical_info.direct_play"],
    ],
  ],
  [
    "nothing of what its track says of another file",
    described,
    3_000_000,
    [
      ["size", "2.86 MB"],
      ["play_method", "player.technical_info.direct_play"],
    ],
  ],
  [
    "how it plays, its size unknown",
    described,
    undefined,
    [["play_method", "player.technical_info.direct_play"]],
  ],
])(
  "the technical info of a file on the phone: %s",
  (_, item, storedSize, expected) => {
    const { technicalLines } = build(
      {
        entries: [{ key: "key-1", item: { ...track(1), ...item } }],
        index: 0,
        media: {
          "key-1": {
            playSessionId: null,
            url: "file:///data/item-1.flac",
            isTranscoding: false,
            mediaSource: null,
          },
        },
      },
      {
        screen: technicalOpen,
        trackOptions: { ...input().trackOptions, storedSize },
      },
    );

    expect(technicalLines?.map(({ label, value }) => [label, value])).toEqual(
      expected.map(([label, value]) => [
        `player.technical_info.${label}`,
        value,
      ]),
    );
  },
);

describe("a book", () => {
  const book = makeAudiobook("1");
  /** In the sixth of twelve chapters, 7:27 in, at 1.25. */
  const reading: AudioPlayerBookInput = {
    book,
    player: makeAudiobookPlayer({
      book,
      chapters: tenMinuteChapters(),
      isPlaying: true,
      rate: 1.25,
    }),
    place: placeAt(3_447),
    bookmarks: [],
    bookmarked: false,
  };
  type Case = {
    player?: Partial<AudioPlayerBookInput["player"]>;
    book?: Partial<Omit<AudioPlayerBookInput, "player">>;
    snapshot?: Partial<AudioSessionSnapshot>;
    overrides?: Partial<AudioPlayerConfigInput>;
  };
  const buildBook = ({ player, book, snapshot, overrides }: Case = {}) =>
    build(
      { kind: "book", ...snapshot },
      {
        t: withValues,
        book: { ...reading, ...book, player: { ...reading.player, ...player } },
        ...overrides,
      },
    );
  const lines = (config: AudioPlayerPresentConfig, group: string) =>
    (config.menu ?? []).filter((line) => line.group === group);
  const checked = (config: AudioPlayerPresentConfig) =>
    (config.menu ?? []).filter((line) => line.checked).map(({ id }) => id);
  const open = (id: string) => ({
    screen: { ...NOTHING_OPEN, list: { id, around: null } },
  });

  test("the book playing, its bar the chapter's", () => {
    const config = buildBook();

    expect(config).toMatchObject({
      kind: "book",
      metadata: { itemId: "1#5", title: "Book 1", subtitle: "A, B" },
      playing: true,
      loading: false,
      positionSec: 447,
      durationSec: 600,
      rate: 1.25,
      shuffled: false,
      repeat: "off",
      favorite: false,
      sleepTimerLabel: null,
      sleepTimerSpoken: null,
      list: null,
      book: {
        chapterTitle: "Chapter F",
        chapterCount: 'audiobooks.chapter_of {"current":6,"total":12}',
        note: 'audiobooks.book_left_percent {"left":"audiobooks.time_left_minutes {\\"minutes\\":50}","percent":48}',
        speedLabel: "1.25×",
        speedOn: true,
        bookmarked: false,
      },
      capabilities: {
        bookmark: true,
        bookPanel: true,
        showsPreviousNext: true,
        canGoNext: true,
        speed: { min: 0.5, max: 3 },
        shuffle: false,
        favorite: false,
      },
    });
    expect(config.metadata.artworkUri).toContain("/Items/cover-1/Images/");
    expect(lines(config, "more")).toEqual([]);
    expect(
      lines(config, "sleepTimer").find(({ id }) => id === "sleep.end")?.label,
    ).toBe("audiobooks.sleep.end_of_chapter");
    expect(checked(config)).toEqual(["sleep.off", "speed.1.25"]);
  });

  // Kept from one launch to the next, the book is on screen before the session has it.
  test.each<[string, Partial<AudioSessionSnapshot>]>([
    ["is empty", { kind: null, entries: [], index: 0, media: {} }],
    ["keeps a queue of music", { kind: "music", live: false }],
  ])("shows over a session that %s", (_, snapshot) => {
    expect(buildBook({ snapshot, player: { isPlaying: false } })).toMatchObject(
      {
        kind: "book",
        metadata: { title: "Book 1" },
        playing: false,
        positionSec: 447,
        durationSec: 600,
      },
    );
  });

  test("without a cover or an author, says neither", () => {
    const { metadata } = buildBook({
      book: { book: makeAudiobook("1", { imageItemId: null, authors: [] }) },
    });

    expect(metadata.artworkUri).toBeUndefined();
    expect(metadata.subtitle).toBeUndefined();
  });

  const finished = { player: { isFinished: true } };
  const running28: Case = { player: { sleepTimer: running } };
  const chapterTimer: Case = { player: { sleepTimer: { mode: "chapter" } } };
  const noSpeed: Case = {
    snapshot: onTv,
    player: { rateRange: null, sleepTimer: null },
    overrides: { tvName: "Living Room" },
  };
  const bounded: Case = {
    snapshot: { output: "cast" },
    player: { rateRange: { min: 0.5, max: 2 }, rate: 2 },
  };
  test.each<
    [string, Case, (config: AudioPlayerPresentConfig) => unknown, unknown]
  >([
    [
      "one chapter needs no line and no previous",
      {
        player: { chapters: tenMinuteChapters(1) },
        book: { place: { position: 47, duration: 600, chapterIndex: 0 } },
      },
      ({ book, capabilities }) => [
        book?.chapterTitle,
        book?.chapterCount,
        capabilities.showsPreviousNext,
      ],
      [null, null, false],
    ],
    [
      "no chapter: the bar is the whole book",
      {
        player: { chapters: [] },
        book: { place: { ...placeAt(3_447), chapterIndex: -1 } },
      },
      ({ book, capabilities, positionSec, durationSec }) => [
        book?.chapterTitle,
        book?.chapterCount,
        capabilities.showsPreviousNext,
        positionSec,
        durationSec,
      ],
      [null, null, false, 3_447, BOOK_SEC],
    ],
    [
      "the last chapter has no next",
      { book: { place: placeAt(BOOK_SEC - 1) } },
      ({ capabilities }) => capabilities.canGoNext,
      false,
    ],
    [
      "a finished book says so",
      finished,
      ({ book }) => book?.note,
      "audiobooks.finished",
    ],
    [
      "a chapter that is only a number is named by it",
      {
        player: {
          chapters: tenMinuteChapters().map((chapter) => ({
            ...chapter,
            title: "006",
          })),
        },
      },
      ({ book }) => book?.chapterTitle,
      'chapters.chapter_number {"number":6}',
    ],
    [
      "the usual speed is not marked",
      { player: { rate: 1 } },
      ({ book }) => [book?.speedLabel, book?.speedOn],
      ["1.0×", false],
    ],
    [
      "a TV with one speed and no timer has neither",
      noSpeed,
      (config) => [
        config.outputName,
        config.capabilities.speed,
        config.sleepTimerLabel,
        config.sleepTimerSpoken,
        config.menu,
      ],
      ["Living Room", null, null, null, []],
    ],
    [
      "a TV offers the speeds it plays",
      bounded,
      (config) => [
        lines(config, "speed").at(-1)?.id,
        checked(config),
        config.book?.speedLabel,
      ],
      ["speed.2", ["sleep.off", "speed.2"], "2.0×"],
    ],
    [
      "the timer stops at the end of the chapter",
      chapterTimer,
      (config) => [
        config.sleepTimerLabel,
        config.sleepTimerSpoken,
        checked(config),
      ],
      [
        "audiobooks.sleep.chapter_short",
        "audiobooks.sleep.end_of_chapter",
        ["sleep.end", "speed.1.25"],
      ],
    ],
    [
      "the timer counts down",
      running28,
      (config) => [
        config.sleepTimerLabel,
        config.sleepTimerSpoken,
        checked(config),
      ],
      [
        "28:10",
        'audiobooks.sleep.minutes {"count":29}',
        ["sleep.30", "speed.1.25"],
      ],
    ],
    [
      "a book on its way waits",
      { player: { isLoading: true, isPlaying: false } },
      ({ loading }) => loading,
      true,
    ],
    [
      "a book short of data waits",
      { player: { isBuffering: true } },
      ({ loading }) => loading,
      true,
    ],
    [
      "a paused one short of data does not",
      { player: { isBuffering: true, isPlaying: false } },
      ({ loading }) => loading,
      false,
    ],
    [
      "a bookmark just added",
      { book: { bookmarked: true } },
      ({ book }) => book?.bookmarked,
      true,
    ],
    [
      "the chapters open",
      { overrides: open("chapters") },
      ({ list }) => [list?.id, list?.rows.length, list?.currentId],
      ["chapters", 12, "5"],
    ],
    [
      "the bookmarks open",
      {
        book: { bookmarks: [makeBookmark("m1", 60), makeBookmark("m2", 700)] },
        overrides: open("bookmarks"),
      },
      ({ list }) => [
        list?.id,
        list?.rows.map(({ id }) => id),
        list?.action?.id,
      ],
      ["bookmarks", ["m1", "m2"], BOOKMARK_ADD_ID],
    ],
    [
      "the books waiting open",
      {
        player: { queue: [makeAudiobook("2")] },
        overrides: open("upNext"),
      },
      ({ list }) => [list?.id, list?.rows.map(({ id }) => id)],
      ["upNext", ["1", "2"]],
    ],
    [
      "a list of music is not a book's",
      { overrides: open("queue") },
      ({ list }) => list,
      null,
    ],
  ])("%s", (_, args, read, expected) => {
    expect(read(buildBook(args))).toEqual(expected);
  });

  test("a row's cover is its own book's, smaller than the screen's", () => {
    const { list, metadata } = buildBook({
      player: { queue: [makeAudiobook("2")] },
      overrides: open("upNext"),
    });

    expect(list?.rows[1].imageUri).toContain("/Items/cover-2/Images/");
    // 240, on the images' steps.
    expect(list?.rows[1].imageUri).toContain("fillWidth=300");
    expect(metadata.artworkUri).toContain("fillWidth=900");
  });

  const source = { Id: "source-1", Size: 80_613_376 };
  const size = "player.technical_info.size";
  const method = "player.technical_info.play_method";
  test.each<[string, Case, [string, string][]]>([
    [
      "the file the server sends",
      {
        player: { partMedia: { mediaSource: source, method: "Transcode" } },
      },
      [
        [size, "76.88 MB"],
        [method, "home.downloads.transcoding"],
      ],
    ],
    // A file on the device needs no server to describe it: the book's page did.
    [
      "the file on the device",
      {
        book: {
          book: makeAudiobook("1", { parts: [{ MediaSources: [source] }] }),
        },
      },
      [
        [size, "76.88 MB"],
        [method, "player.technical_info.direct_play"],
      ],
    ],
    ["nothing known of it", {}, []],
  ])("the technical info: %s", (_, args, expected) => {
    const { technicalLines } = buildBook({
      ...args,
      overrides: { screen: technicalOpen },
    });

    expect(technicalLines?.map(({ label, value }) => [label, value])).toEqual(
      expected,
    );
  });

  test("the book's buttons say what they do, the seconds with them", () => {
    const { ui } = buildBook();

    expect(ui).toMatchObject({ seekBackwardSec: 15, seekForwardSec: 30 });
    expect(ui.strings).toMatchObject({
      skipBack: 'audiobooks.skip_back_seconds {"seconds":15}',
      skipForward: 'audiobooks.skip_forward_seconds {"seconds":30}',
    });
  });

  test("each of the book's buttons is named by a sentence", () => {
    const { strings } = buildBook({ overrides: { t: english } }).ui;

    expect(strings).toMatchObject({
      previousChapter: "Previous chapter",
      nextChapter: "Next chapter",
      bookmark: "Add a bookmark here",
      bookmarkAdded: "Bookmark added",
      speed: "Playback speed",
      bookPanel: "Chapters, bookmarks and up next",
      openChapters: "Open chapters",
      listRemove: "Remove",
      listPlaying: "Now playing",
    });
  });
});

describe("where the screen stands", () => {
  afterEach(() => stubReactNative({ OS: "ios" }));

  it.each([
    ["panel", false],
    ["fullScreen", true],
  ] as const)("on iOS it is what was asked: %s, %s", (place, closesToPanel) => {
    stubReactNative({ OS: "ios" });
    expect(build({}, { place, closesToPanel })).toMatchObject({
      place,
      closesToPanel,
    });
  });

  it("Android has no panel, and is told nothing of it", () => {
    stubReactNative({ OS: "android" });
    const config = build({}, { place: "fullScreen", closesToPanel: false });
    expect(config).not.toHaveProperty("place");
    expect(config).not.toHaveProperty("closesToPanel");
  });
});
