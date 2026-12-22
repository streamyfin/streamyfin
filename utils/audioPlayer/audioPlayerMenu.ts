import type { TFunction } from "i18next";
import {
  AUDIOBOOK_PLAYBACK_RATES,
  AUDIOBOOK_SLEEP_TIMER_MINUTES,
} from "@/constants/Audiobooks";
import type { AudioPlayerMenuLine } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import { formatClock, formatRate } from "@/utils/audiobooks/format";
import {
  SLEEP_TIMER_OFF,
  type SleepTimer,
  sleepTimerForMinutes,
} from "@/utils/audiobooks/sleepTimer";

/** What a line chosen in one of the audio screen's menus asks of the session. */
export type AudioMenuCommand =
  | { kind: "sleepTimer"; timer: SleepTimer }
  | { kind: "rate"; rate: number };

/** Music stops at the end of its track, a book at the end of its chapter: the "chapter" mode stands for either. */
type EndOf = "track" | "chapter";

const MINUTE_MS = 60_000;

export const sleepTimerLines = (
  timer: SleepTimer,
  endOf: EndOf,
  t: TFunction,
): AudioPlayerMenuLine[] => [
  {
    id: "sleep.title",
    group: "sleepTimer",
    role: "title",
    label:
      timer.mode === "duration"
        ? t("audiobooks.sleep.title_minutes_left", {
            count: Math.ceil(timer.remainingMs / MINUTE_MS),
          })
        : t("audiobooks.sleep.title"),
  },
  {
    id: "sleep.off",
    group: "sleepTimer",
    label: t("audiobooks.sleep.off"),
    checked: timer.mode === "off",
  },
  ...AUDIOBOOK_SLEEP_TIMER_MINUTES.map(
    (minutes): AudioPlayerMenuLine => ({
      id: `sleep.${minutes}`,
      group: "sleepTimer",
      label: t("audiobooks.sleep.minutes", { count: minutes }),
      checked:
        timer.mode === "duration" && timer.totalMs === minutes * MINUTE_MS,
    }),
  ),
  {
    id: "sleep.end",
    group: "sleepTimer",
    label:
      endOf === "track"
        ? t("audiobooks.sleep.end_of_track")
        : t("audiobooks.sleep.end_of_chapter"),
    checked: timer.mode === "chapter",
  },
];

/** The text under the moon; null when the timer is off. */
export const sleepTimerLabel = (
  timer: SleepTimer,
  endOf: EndOf,
  t: TFunction,
): string | null => {
  if (timer.mode === "off") return null;
  if (timer.mode === "duration") return formatClock(timer.remainingMs / 1000);
  return endOf === "track"
    ? t("audiobooks.sleep.track_short")
    : t("audiobooks.sleep.chapter_short");
};

/** The speeds the output can play; none for an output that plays one speed only. */
export const speedLines = (
  rate: number,
  range: { min: number; max: number } | null,
  t: TFunction,
): AudioPlayerMenuLine[] => {
  if (!range) return [];
  return [
    {
      id: "speed.title",
      group: "speed",
      role: "title",
      label: t("playback_speed.speed"),
    },
    ...AUDIOBOOK_PLAYBACK_RATES.filter(
      (value) => value >= range.min && value <= range.max,
    ).map(
      (value): AudioPlayerMenuLine => ({
        id: `speed.${value}`,
        group: "speed",
        label: formatRate(value),
        checked: value === rate,
      }),
    ),
  ];
};

/** Reads a chosen line's id back; null for a title or an id no menu here writes. */
export const audioMenuCommand = (id: string): AudioMenuCommand | null => {
  if (id === "sleep.off") return { kind: "sleepTimer", timer: SLEEP_TIMER_OFF };
  if (id === "sleep.end") {
    return { kind: "sleepTimer", timer: { mode: "chapter" } };
  }
  const minutes = AUDIOBOOK_SLEEP_TIMER_MINUTES.find(
    (value) => id === `sleep.${value}`,
  );
  if (minutes) {
    return { kind: "sleepTimer", timer: sleepTimerForMinutes(minutes) };
  }
  const rate = AUDIOBOOK_PLAYBACK_RATES.find(
    (value) => id === `speed.${value}`,
  );
  return rate ? { kind: "rate", rate } : null;
};
