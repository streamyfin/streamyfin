import type { TFunction } from "i18next";
import type { AudioPlayerMenuLine } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import {
  SLEEP_TIMER_OFF,
  type SleepTimer,
  sleepTimerForMinutes,
} from "@/utils/audiobooks/sleepTimer";
import {
  type AudioMenuCommand,
  audioMenuCommand,
  sleepTimerLabel,
  sleepTimerLines,
  sleepTimerSpoken,
  speedLines,
  type TrackOptionState,
  trackOptionLines,
} from "./audioPlayerMenu";

/** The key and its values, so a case reads both. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

/** 28 min 10 s left of half an hour. */
const running: SleepTimer = {
  mode: "duration",
  totalMs: 30 * 60_000,
  remainingMs: 28 * 60_000 + 10_000,
};
const untilTheEnd: SleepTimer = { mode: "chapter" };

const minutes = (count: number) =>
  `audiobooks.sleep.minutes {"count":${count}}`;

const ids = (lines: AudioPlayerMenuLine[]) => lines.map(({ id }) => id);
const checked = (lines: AudioPlayerMenuLine[]) =>
  ids(lines.filter((line) => line.checked));

describe("sleepTimerLines", () => {
  it("lists the title, off, the seven lengths and the end of the track", () => {
    const lines = sleepTimerLines(SLEEP_TIMER_OFF, "track", t);

    expect(ids(lines)).toEqual([
      "sleep.title",
      "sleep.off",
      "sleep.5",
      "sleep.10",
      "sleep.15",
      "sleep.30",
      "sleep.45",
      "sleep.60",
      "sleep.90",
      "sleep.end",
    ]);
    expect(lines[0]).toEqual({
      id: "sleep.title",
      group: "sleepTimer",
      role: "title",
      label: "audiobooks.sleep.title",
    });
    expect(lines.every(({ group }) => group === "sleepTimer")).toBe(true);
    expect(checked(lines)).toEqual(["sleep.off"]);
    expect(lines[2].label).toBe('audiobooks.sleep.minutes {"count":5}');
    expect(lines.at(-1)?.label).toBe("audiobooks.sleep.end_of_track");
  });

  it("checks the length running and says the minutes left in its title", () => {
    const lines = sleepTimerLines(running, "track", t);

    expect(checked(lines)).toEqual(["sleep.30"]);
    expect(lines[0].label).toBe(
      'audiobooks.sleep.title_minutes_left {"count":29}',
    );
  });

  it("checks the end of the chapter for a book that stops there", () => {
    const lines = sleepTimerLines(untilTheEnd, "chapter", t);

    expect(checked(lines)).toEqual(["sleep.end"]);
    expect(lines.at(-1)?.label).toBe("audiobooks.sleep.end_of_chapter");
    expect(lines[0].label).toBe("audiobooks.sleep.title");
  });
});

describe("sleepTimerLabel", () => {
  it.each<[string, SleepTimer, "track" | "chapter", string | null]>([
    ["the time left", running, "track", "28:10"],
    ["the track", untilTheEnd, "track", "audiobooks.sleep.track_short"],
    ["the chapter", untilTheEnd, "chapter", "audiobooks.sleep.chapter_short"],
    ["nothing when off", SLEEP_TIMER_OFF, "track", null],
  ])("says %s", (_, timer, endOf, label) => {
    expect(sleepTimerLabel(timer, endOf, t)).toBe(label);
  });
});

describe("sleepTimerSpoken", () => {
  const left = (remainingMs: number): SleepTimer => ({
    mode: "duration",
    totalMs: 30 * 60_000,
    remainingMs,
  });

  it.each<[string, SleepTimer, "track" | "chapter", string | null]>([
    ["the minutes left", running, "track", minutes(29)],
    ["the last minute", left(1000), "track", minutes(1)],
    ["the track", untilTheEnd, "track", "audiobooks.sleep.end_of_track"],
    ["the chapter", untilTheEnd, "chapter", "audiobooks.sleep.end_of_chapter"],
    ["nothing when off", SLEEP_TIMER_OFF, "track", null],
  ])("says %s", (_, timer, endOf, said) => {
    expect(sleepTimerSpoken(timer, endOf, t)).toBe(said);
  });

  // A screen reader on the moon reads each new text out: one a second never lets it finish.
  it("says the same thing for a whole minute", () => {
    const said = Array.from({ length: 60 }, (_, second) =>
      sleepTimerSpoken(left(29 * 60_000 - second * 1000), "track", t),
    );

    expect(new Set(said)).toEqual(new Set([minutes(29)]));
    expect(sleepTimerSpoken(left(28 * 60_000), "track", t)).toBe(minutes(28));
  });
});

describe("speedLines", () => {
  it("offers nothing on an output that plays one speed", () => {
    expect(speedLines(1, null, t)).toEqual([]);
  });

  it("lists every speed under its title and checks the one playing", () => {
    const lines = speedLines(1.25, { min: 0.5, max: 3 }, t);

    expect(lines).toHaveLength(15);
    expect(lines[0]).toEqual({
      id: "speed.title",
      group: "speed",
      role: "title",
      label: "playback_speed.speed",
    });
    expect(checked(lines)).toEqual(["speed.1.25"]);
    expect(lines.find(({ id }) => id === "speed.1.25")?.label).toBe("1.25×");
  });

  it("keeps to what the output can play", () => {
    const lines = speedLines(1, { min: 0.5, max: 2 }, t);

    expect(lines).toHaveLength(13);
    expect(ids(lines)).toContain("speed.2");
    expect(ids(lines)).not.toContain("speed.2.5");
    expect(ids(lines)).not.toContain("speed.3");
  });
});

describe("audioMenuCommand", () => {
  it.each([
    ["sleep.off", { kind: "sleepTimer", timer: SLEEP_TIMER_OFF }],
    ["sleep.30", { kind: "sleepTimer", timer: sleepTimerForMinutes(30) }],
    ["sleep.end", { kind: "sleepTimer", timer: untilTheEnd }],
    ["speed.1.25", { kind: "rate", rate: 1.25 }],
    ["speed.3", { kind: "rate", rate: 3 }],
    ["sleep.title", null],
    ["sleep.7", null],
    ["speed.title", null],
    ["speed.abc", null],
    ["speed.4", null],
    ["speed.", null],
    ["x", null],
  ])("reads %s", (id, command) => {
    expect(audioMenuCommand(id)).toEqual(command);
  });

  it("reads back every choice the two menus write", () => {
    const choices = [
      ...sleepTimerLines(SLEEP_TIMER_OFF, "track", t),
      ...speedLines(1, { min: 0.5, max: 3 }, t),
    ].filter(({ role }) => role !== "title");

    expect(choices).toHaveLength(23);
    expect(choices.filter(({ id }) => audioMenuCommand(id) === null)).toEqual(
      [],
    );
  });
});

describe("trackOptionLines", () => {
  const nothing: TrackOptionState = {
    download: "none",
    cached: false,
    hasAlbum: false,
    hasArtist: false,
  };
  const lines = (state: Partial<TrackOptionState>) =>
    trackOptionLines({ ...nothing, ...state }, t);
  const always = ["track.playNext", "track.addToQueue", "track.addToPlaylist"];

  it("lists what can be done with a track, in three groups", () => {
    const all = lines({ hasAlbum: true, hasArtist: true });

    expect(ids(all)).toEqual([
      ...always,
      "track.download",
      "track.album",
      "track.artist",
    ]);
    expect(all.every(({ group }) => group === "more")).toBe(true);
    expect(ids(all.filter((line) => line.separatorBefore))).toEqual([
      "track.download",
      "track.album",
    ]);
  });

  it.each<[string, Partial<TrackOptionState>, string[]]>([
    ["nothing but the track", {}, ["track.download"]],
    [
      "a download on its way",
      { download: "downloading" },
      ["track.downloading (greyed)"],
    ],
    [
      "a downloaded track",
      { download: "downloaded" },
      ["track.downloaded (greyed)", "track.delete: delete_download"],
    ],
    [
      "a copy the cache holds",
      { cached: true },
      ["track.download", "track.cached (greyed)", "track.delete: delete_cache"],
    ],
    [
      "an artist alone",
      { hasArtist: true },
      ["track.download", "track.artist"],
    ],
  ])("%s", (_, state, expected) => {
    const rest = lines(state).slice(always.length);

    expect(
      rest.map(({ id, enabled, destructive, label }) =>
        [
          id,
          enabled === false ? " (greyed)" : "",
          destructive ? `: ${label.replace("music.track_options.", "")}` : "",
        ].join(""),
      ),
    ).toEqual(expected);
    expect(rest[0].separatorBefore).toBe(true);
    expect(
      rest
        .filter(({ id }) => id === "track.artist")
        .map((l) => l.separatorBefore),
    ).toEqual(state.hasArtist ? [true] : []);
  });

  it.each<[string, AudioMenuCommand | null]>([
    ["track.playNext", { kind: "track", option: "playNext" }],
    ["track.addToQueue", { kind: "track", option: "addToQueue" }],
    ["track.addToPlaylist", { kind: "track", option: "addToPlaylist" }],
    ["track.download", { kind: "track", option: "download" }],
    ["track.delete", { kind: "track", option: "delete" }],
    ["track.album", { kind: "track", option: "album" }],
    ["track.artist", { kind: "track", option: "artist" }],
    ["track.downloading", null],
    ["track.downloaded", null],
    ["track.cached", null],
    ["track.x", null],
  ])("reads %s back", (id, command) => {
    expect(audioMenuCommand(id)).toEqual(command);
  });
});
