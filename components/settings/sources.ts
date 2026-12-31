/**
 * The choices of the selects that name a source: built at run time, from the
 * server (the languages) or from lists that live outside the registry.
 */
import type {
  BaseItemDto,
  CultureDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { PLAYBACK_SPEEDS } from "@/components/PlaybackSpeedSelector";
import { MUSIC_CACHE_SIZES_MB } from "@/constants/Music";
import { bitrateLabel, PLAYBACK_BITRATES } from "@/utils/bitrate";
import { toTabBarLibrary } from "@/utils/library/tabBarLibrary";
import { formatUnit, type ResolvedOption } from "./rows/options";

export const playbackSpeedChoices = (
  t: TFunction,
  language: string,
): ResolvedOption[] =>
  PLAYBACK_SPEEDS.map(({ value }) => ({
    value,
    label: formatUnit(t, "speed", value, language),
  }));

/** Auto first, then the caps, named as the player names them. */
export const bitrateChoices = (t: TFunction): ResolvedOption[] =>
  PLAYBACK_BITRATES.map((bitrate) => ({
    value: bitrate,
    label: bitrateLabel(t, bitrate),
  }));

/** None first, then the server's languages. */
export const cultureChoices = (
  cultures: readonly CultureDto[],
  t: TFunction,
): ResolvedOption[] => [
  { value: null, label: t("common.none") },
  ...cultures.map((culture) => ({
    value: culture,
    label:
      culture.DisplayName ||
      culture.ThreeLetterISOLanguageName ||
      t("home.settings.subtitles.unknown_language"),
  })),
];

const SUBTITLE_FONTS = [
  ["System", "home.settings.subtitles.fonts.system"],
  ["sans-serif", "home.settings.subtitles.fonts.sans_serif"],
  ["serif", "home.settings.subtitles.fonts.serif"],
  ["monospace", "home.settings.subtitles.fonts.monospace"],
  ["opendyslexic", "home.settings.subtitles.fonts.dyslexic"],
] as const;

export const subtitleFontChoices = (t: TFunction): ResolvedOption[] =>
  SUBTITLE_FONTS.map(([value, key]) => ({ value, label: t(key) }));

// biome-ignore-start lint/plugin: subtitle colors the viewer picks, stored in their settings
const SUBTITLE_COLORS = [
  ["#FFFFFF", "home.settings.subtitles.colors.white"],
  ["#FFFF00", "home.settings.subtitles.colors.yellow"],
  ["#00FFFF", "home.settings.subtitles.colors.cyan"],
  ["#00FF00", "home.settings.subtitles.colors.green"],
  ["#FF00FF", "home.settings.subtitles.colors.magenta"],
  ["#FF0000", "home.settings.subtitles.colors.red"],
] as const;
// biome-ignore-end lint/plugin: subtitle colors

export const subtitleColorChoices = (t: TFunction): ResolvedOption[] =>
  SUBTITLE_COLORS.map(([value, key]) => ({ value, label: t(key) }));

export const musicCacheSizeChoices = (
  t: TFunction,
  language: string,
): ResolvedOption[] =>
  MUSIC_CACHE_SIZES_MB.map((value) => ({
    value,
    label: formatUnit(t, "megabytes", value, language),
  }));

/** The system's language first (nothing stored), then the app's, as the app lists them. */
export const appLanguageChoices = (
  languages: readonly { readonly label: string; readonly value: string }[],
  t: TFunction,
): ResolvedOption[] => [
  { value: undefined, label: t("home.settings.languages.system") },
  ...languages.map(({ label, value }) => ({ value, label })),
];

/** The user's libraries, by the id the setting keeps. */
export const libraryChoices = (
  views: readonly BaseItemDto[],
): ResolvedOption[] =>
  views.flatMap((view) =>
    view.Id ? [{ value: view.Id, label: view.Name ?? view.Id }] : [],
  );

/** No tab first, then the user's libraries, as the setting keeps one. */
export const tabBarLibraryChoices = (
  views: readonly BaseItemDto[],
  t: TFunction,
): ResolvedOption[] => [
  { value: null, label: t("common.none") },
  ...views.flatMap((view) =>
    view.Id
      ? [{ value: toTabBarLibrary(view), label: view.Name ?? view.Id }]
      : [],
  ),
];
