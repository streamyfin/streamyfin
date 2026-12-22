import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import type { AudioPlayerPresentConfig } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { AudioSessionSnapshot } from "@/services/audio/AudioSession";
import type { OutputFeatures } from "@/services/audio/output";
import { makeApi } from "@/test-utils/jellyfinApi";
import en from "@/translations/en.json";
import { defaultValues } from "@/utils/atoms/settings";
import {
  SLEEP_TIMER_OFF,
  type SleepTimer,
} from "@/utils/audiobooks/sleepTimer";
import {
  type AudioPlayerConfigInput,
  buildAudioPlayerConfig,
  nextRepeat,
} from "./buildAudioPlayerConfig";

const t = ((key: string) => key) as unknown as TFunction;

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
  screen: { list: null, technicalOpen: false },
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
const queueOpen = { list: { id: "queue", around: null }, technicalOpen: false };
const technicalOpen = { list: null, technicalOpen: true };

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
      sleepLines(config),
    ],
    ["Living Room", false, null, []],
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
      sleepLines(config)
        .filter(({ checked }) => checked)
        .map(({ id }) => id),
    ],
    ["28:10", ["sleep.30"]],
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
  const screen = {
    list: { id: "chapters", around: null },
    technicalOpen: false,
  };

  expect(build({}, { screen }).list).toBeNull();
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
  ["a book", { kind: "book" }],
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
