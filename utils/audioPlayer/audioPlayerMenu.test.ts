import type { TFunction } from "i18next";
import type { AudioPlayerMenuLine } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import {
  SLEEP_TIMER_OFF,
  type SleepTimer,
  sleepTimerForMinutes,
} from "@/utils/audiobooks/sleepTimer";
import {
  audioMenuCommand,
  sleepTimerLabel,
  sleepTimerLines,
  speedLines,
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
