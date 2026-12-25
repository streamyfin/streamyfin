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
  | { kind: "rate"; rate: number }
  | { kind: "track"; option: TrackOption };

/** What the "more" menu does with the track playing. */
export type TrackOption =
  | "playNext"
  | "addToQueue"
  | "addToPlaylist"
  | "download"
  | "delete"
  | "album"
  | "artist";

export interface TrackOptionState {
  download: "none" | "downloading" | "downloaded";
  /** A copy of the cache only. */
  cached: boolean;
  /** The bytes of the copy on the phone, kept or of the cache. */
  storedSize?: number;
  hasAlbum: boolean;
  hasArtist: boolean;
}

/** Music stops at the end of its track, a book at the end of its chapter: the "chapter" mode stands for either. */
type EndOf = "track" | "chapter";

const MINUTE_MS = 60_000;

const minutesLeft = (remainingMs: number) => Math.ceil(remainingMs / MINUTE_MS);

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
            count: minutesLeft(timer.remainingMs),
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

/**
 * What a screen reader says of the running timer; null when it is off. In
 * minutes: it reads a text again each time it changes, and the label changes
 * each second.
 */
export const sleepTimerSpoken = (
  timer: SleepTimer,
  endOf: EndOf,
  t: TFunction,
): string | null => {
  if (timer.mode === "off") return null;
  if (timer.mode === "duration")
    return t("audiobooks.sleep.minutes", {
      count: minutesLeft(timer.remainingMs),
    });
  return endOf === "track"
    ? t("audiobooks.sleep.end_of_track")
    : t("audiobooks.sleep.end_of_chapter");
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

const TRACK_OPTIONS: readonly TrackOption[] = [
  "playNext",
  "addToQueue",
  "addToPlaylist",
  "download",
  "delete",
  "album",
  "artist",
];

/** The track's options, as the music lists' own sheet has them; its favorite is the screen's heart. */
export const trackOptionLines = (
  { download, cached, hasAlbum, hasArtist }: TrackOptionState,
  t: TFunction,
): AudioPlayerMenuLine[] => {
  const line = (
    id: string,
    label: string,
    rest: Partial<AudioPlayerMenuLine> = {},
  ): AudioPlayerMenuLine => ({
    id: `track.${id}`,
    group: "more",
    label,
    ...rest,
  });
  const downloaded = download === "downloaded";
  const onlyCached = cached && !downloaded;
  return [
    line("playNext", t("music.track_options.play_next"), { icon: "playNext" }),
    line("addToQueue", t("music.track_options.add_to_queue"), {
      icon: "addToQueue",
    }),
    line("addToPlaylist", t("music.track_options.add_to_playlist"), {
      icon: "addToPlaylist",
    }),
    download === "none"
      ? line("download", t("music.track_options.download"), {
          icon: "download",
          separatorBefore: true,
        })
      : line(
          download,
          downloaded
            ? t("music.track_options.downloaded")
            : t("music.track_options.downloading"),
          {
            icon: downloaded ? "downloaded" : "download",
            enabled: false,
            separatorBefore: true,
          },
        ),
    ...(onlyCached
      ? [line("cached", t("music.track_options.cached"), { enabled: false })]
      : []),
    ...(downloaded || onlyCached
      ? [
          line(
            "delete",
            downloaded
              ? t("music.track_options.delete_download")
              : t("music.track_options.delete_cache"),
            { icon: "delete", destructive: true },
          ),
        ]
      : []),
    ...(hasAlbum
      ? [
          line("album", t("music.track_options.go_to_album"), {
            icon: "album",
            separatorBefore: true,
          }),
        ]
      : []),
    ...(hasArtist
      ? [
          line("artist", t("music.track_options.go_to_artist"), {
            icon: "artist",
            ...(hasAlbum ? {} : { separatorBefore: true }),
          }),
        ]
      : []),
  ];
};

/** Reads a chosen line's id back; null for a title or an id no menu here writes. */
export const audioMenuCommand = (id: string): AudioMenuCommand | null => {
  if (id === "sleep.off") return { kind: "sleepTimer", timer: SLEEP_TIMER_OFF };
  if (id === "sleep.end") {
    return { kind: "sleepTimer", timer: { mode: "chapter" } };
  }
  const option = TRACK_OPTIONS.find((value) => id === `track.${value}`);
  if (option) return { kind: "track", option };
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
