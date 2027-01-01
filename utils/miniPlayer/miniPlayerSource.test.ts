import {
  type MiniPlayerSource,
  type MiniPlayerSourceInput,
  miniPlayerSource,
} from "./miniPlayerSource";

const input = (
  overrides: Partial<MiniPlayerSourceInput>,
): MiniPlayerSourceInput => ({
  hasBook: false,
  hasTrack: false,
  audio: { output: "phone", live: true },
  remote: { connected: false, phase: "none", canSeek: true },
  ...overrides,
});
const onCast = { output: "cast", live: true } as const;
// A cross or a swipe down would stop what a whole room listens to.
const onTv = { onTv: true, showsClose: false, swipeDownStops: false };

// A queue restored at launch and left alone: paused, not live.
const kept = { output: "phone", live: false } as const;
const tv = (phase: MiniPlayerSourceInput["remote"]["phase"]) => ({
  connected: true,
  phase,
  canSeek: true,
});

const source = (overrides: Partial<MiniPlayerSource>): MiniPlayerSource => ({
  kind: "music",
  secondButton: "next",
  onTv: false,
  showsClose: true,
  swipeDownStops: true,
  swipesTracks: true,
  ...overrides,
});
const book = {
  kind: "book",
  secondButton: "skipBack",
  swipesTracks: false,
} as const;
const film = source({
  kind: "remoteVideo",
  secondButton: "skipBack",
  swipesTracks: false,
  ...onTv,
});

test.each<[string, Partial<MiniPlayerSourceInput>, MiniPlayerSource | null]>([
  ["nothing loaded shows no bar", {}, null],
  ["a track skips to the next one", { hasTrack: true }, source({})],
  ["a book skips back", { hasBook: true }, source(book)],
  [
    "a book comes before a track, both restored",
    { hasBook: true, hasTrack: true },
    source(book),
  ],
  [
    "a track on a TV says so, and cannot be closed from here",
    { hasTrack: true, audio: onCast },
    source(onTv),
  ],
  [
    "a book on a TV says so, and cannot be closed from here",
    { hasBook: true, audio: onCast },
    source({ ...book, ...onTv }),
  ],
  [
    "music playing comes before a film on the TV",
    { hasTrack: true, remote: tv("playing") },
    source({}),
  ],
  [
    "a book on a device that does not seek has none either",
    {
      hasBook: true,
      audio: { output: "playon", live: true },
      remote: { ...tv("playing"), canSeek: false },
    },
    source({ ...book, ...onTv, secondButton: null }),
  ],
  [
    "a book on the phone has its own, whatever the TV does",
    { hasBook: true, remote: { ...tv("playing"), canSeek: false } },
    source(book),
  ],
  [
    "a film on a device that does not seek has no way back",
    { remote: { ...tv("playing"), canSeek: false } },
    { ...film, secondButton: null },
  ],
  [
    "a film on the TV comes before a kept queue",
    { hasTrack: true, audio: kept, remote: tv("playing") },
    film,
  ],
  [
    "a film on the TV comes before a kept book",
    { hasBook: true, audio: kept, remote: tv("paused") },
    film,
  ],
  ["a paused film stays", { audio: kept, remote: tv("paused") }, film],
  ["a film that loads is there", { audio: kept, remote: tv("loading") }, film],
  [
    "between two episodes it stays",
    { audio: kept, remote: tv("between") },
    film,
  ],
  ...(["none", "stopped", "ended"] as const).flatMap(
    (
      phase,
    ): [string, Partial<MiniPlayerSourceInput>, MiniPlayerSource | null][] => [
      [
        `${phase} on the TV shows no bar`,
        { audio: kept, remote: tv(phase) },
        null,
      ],
      [
        `${phase} on the TV gives the kept queue back`,
        { hasTrack: true, audio: kept, remote: tv(phase) },
        source({}),
      ],
    ],
  ),
  [
    "a TV no longer connected shows no bar",
    { audio: kept, remote: { ...tv("playing"), connected: false } },
    null,
  ],
])("%s", (_label, overrides, expected) => {
  expect(miniPlayerSource(input(overrides))).toEqual(expected);
});
