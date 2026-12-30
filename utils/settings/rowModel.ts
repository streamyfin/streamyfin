/**
 * One settings row, as the phone and the TV both draw it: its value, whether
 * the admin locked it, whether it is greyed out and why, whether it shows,
 * and what a reset would bring it back to.
 *
 * Pure, and free of React Native like the registry: `hooks/useSettingRow.ts`
 * plugs it into the settings, and the screens are two skins over it.
 */
import { AUTO_BITRATE_KEY } from "@/constants/Bitrate";
import type { PluginLockableSettings, Settings } from "@/utils/atoms/settings";
import {
  hasMeaningfulSettingValue,
  type NormalizePluginValue,
} from "@/utils/atoms/settingsOverrides";
import type { RemotePlaybackQuality } from "@/utils/cast/remoteQuality";
import {
  ORIGINAL_LANGUAGE,
  supportsOriginalAudioLanguage,
} from "@/utils/jellyfin/serverVersion";
import { searchEngineInUse } from "@/utils/searchEngine";
import { defaultFor, isInternal, SETTINGS_REGISTRY } from "./registry";
import type {
  DisplayedEntry,
  PlatformFamily,
  SettingCondition,
  SettingControl,
  SettingKey,
  SettingValue,
} from "./types";

export const DISABLED_BY_ADMIN = "home.settings.disabled_by_admin";

/** What a row reads besides its own entry. */
export interface RowContext {
  readonly platform: PlatformFamily;
  /** The settings as the app applies them: defaults, the user's, the admin's locks on top. */
  readonly settings: Settings;
  /** The user's own settings, before the plugin's; null until they are read. */
  readonly stored: Partial<Settings> | null;
  /** What the plugin sent under the app's names; undefined with no plugin, or before it answers. */
  readonly plugin: PluginLockableSettings | undefined;
  /** What renders the video: the native chrome, or the classic controls. */
  readonly player: "native" | "classic";
  /** What decodes it. */
  readonly engine: "mpv" | "exoplayer";
  readonly syncPlay: boolean;
  /** The Apple TV's system major version; null on any other device. */
  readonly tvosVersion: number | null;
  /** Android's API level; null on any other device. */
  readonly androidApi: number | null;
  /** The Jellyfin server's version; null until it is known. */
  readonly serverVersion: string | null;
  /** How the app reads a value the plugin sends. */
  readonly normalize: NormalizePluginValue;
}

export interface RowState<K extends SettingKey> {
  readonly key: K;
  /** The platform's variant when it has one. */
  readonly titleKey: string;
  readonly descriptionKey: string | undefined;
  readonly control: SettingControl<NonNullable<SettingValue<K>>>;
  /** As stored, even outside today's choices or bounds: nothing rewrites it. */
  readonly value: Settings[K];
  /** What the app applies, which the row shows: the value, or what an unset videoPlayer resolves to. */
  readonly appliedValue: Settings[K];
  readonly visible: boolean;
  readonly locked: boolean;
  /** Locked, or waiting on another setting. */
  readonly disabled: boolean;
  /** Translation key of the sentence that says why, or null. */
  readonly disabledReason: string | null;
  /** No menu, picker page or keyboard opens, and no write goes out, without it. */
  readonly canOpen: boolean;
  /** The choices that wait on another setting: listed, greyed. */
  readonly closedChoices: readonly unknown[];
  /** What a reset brings the row back to. */
  readonly referenceValue: Settings[K];
  /** The user has a value of their own, not the reference; never on a row a reset leaves alone, locked or kept. */
  readonly changed: boolean;
  /** The audio language picker offers the original language (Jellyfin 12 and later). */
  readonly offersOriginalLanguage: boolean;
}

/**
 * Why a row waits on another setting: one whole sentence per setting it
 * waits on, so each language words it its own way.
 */
const WAITS_ON: Partial<Record<SettingKey, string>> = {
  autoPlayNextEpisode: "home.settings.disabled_reasons.autoplay_off",
  enablePlayerGestures: "home.settings.disabled_reasons.player_gestures_off",
  enableHoldToSpeed: "home.settings.disabled_reasons.hold_to_speed_off",
  subtitlesOnMute: "home.settings.disabled_reasons.subtitles_on_mute_off",
  subtitleBackground: "home.settings.disabled_reasons.subtitle_background_off",
  audioLookaheadEnabled: "home.settings.disabled_reasons.lookahead_off",
  streamyStatsServerUrl: "home.settings.disabled_reasons.no_streamystats_url",
  showHeroCarousel: "home.settings.disabled_reasons.hero_carousel_off",
};

/**
 * A lock on another setting that locks the row too. Picking an audio language
 * can turn playDefaultAudioTrack off (the original language does), which that
 * lock forbids: the profile writer refuses every language then.
 */
const LOCKED_WITH: Partial<Record<SettingKey, SettingKey>> = {
  defaultAudioLanguage: "playDefaultAudioTrack",
};

/**
 * What the TV's classic player does not read: it plays the next episode
 * whatever they say. Their rows wait on the native player there; the day the
 * classic one reads them, this goes.
 */
const TV_NATIVE_PLAYER_ONLY: ReadonlySet<SettingKey> = new Set<SettingKey>([
  "autoPlayNextEpisode",
  "stillWatchingPreset",
]);

const waitsOnNativePlayer = (
  key: SettingKey,
  { platform, player }: RowContext,
): boolean =>
  TV_NATIVE_PLAYER_ONLY.has(key) &&
  (platform === "tvos" || platform === "androidtv") &&
  player !== "native";

/**
 * A key the app resolves itself when unset, or set outside what the platform
 * offers: videoPlayer follows the platform's player (getActiveVideoPlayer), and
 * its row names the one that plays, as the old picker did. searchEngine is the
 * device's pick: an account without its address is answered by Jellyfin.
 */
const APPLIED: Partial<Record<SettingKey, (context: RowContext) => unknown>> = {
  videoPlayer: (context) =>
    context.platform === "androidtv"
      ? context.engine === "exoplayer"
        ? 1
        : 0
      : context.player === "native"
        ? 2
        : 0,
  searchEngine: ({ settings }) => searchEngineInUse(settings),
};

/** The Android TV engine row says what the engine in use does not do. */
const engineNoteFor = (
  key: SettingKey,
  { platform, engine }: RowContext,
): string | undefined =>
  key === "videoPlayer" && platform === "androidtv" && engine === "mpv"
    ? "home.settings.video_player.mpv_note"
    : undefined;

const NEEDS_TVOS: Partial<Record<number, string>> = {
  26: "home.settings.disabled_reasons.needs_tvos_26",
};

/** The sentence for a condition that greys a row; a test holds every condition of the registry to one. */
export const disabledReasonFor = (
  condition: SettingCondition,
): string | undefined => {
  switch (condition.kind) {
    case "setting":
    case "settingFilled":
      return WAITS_ON[condition.key];
    case "tvosVersion":
      return NEEDS_TVOS[condition.atLeast];
    default:
      return undefined;
  }
};

const holds = (condition: SettingCondition, context: RowContext): boolean => {
  switch (condition.kind) {
    case "setting":
      return Object.is(context.settings[condition.key], condition.equals);
    case "settingFilled":
      return hasMeaningfulSettingValue(context.settings[condition.key]);
    case "player":
      return context.player === condition.is;
    case "engine":
      return context.engine === condition.is;
    case "syncPlay":
      return context.syncPlay;
    case "tvosVersion":
      return (
        context.tvosVersion !== null && context.tvosVersion >= condition.atLeast
      );
    case "androidApi":
      return (
        context.androidApi !== null && context.androidApi >= condition.atLeast
      );
  }
};

/**
 * The condition a row waits on, or undefined. A setting that waits itself
 * holds back the rows that wait on it, and its own condition comes first: the
 * row names the one switch that can be turned on.
 */
const waitedOn = (
  condition: SettingCondition | undefined,
  context: RowContext,
): SettingCondition | undefined => {
  if (!condition) return undefined;
  const on =
    condition.kind === "setting" ? SETTINGS_REGISTRY[condition.key] : undefined;
  const above =
    on && !isInternal(on) ? waitedOn(on.enabledWhen, context) : undefined;
  return above ?? (holds(condition, context) ? undefined : condition);
};

const closedChoicesOf = (
  control: SettingControl<unknown>,
  context: RowContext,
): readonly unknown[] =>
  control.kind === "select" && "options" in control
    ? control.options
        .filter(
          ({ enabledWhen }) => enabledWhen && !holds(enabledWhen, context),
        )
        .map(({ value }) => value)
    : [];

const languageOf = (value: object): unknown =>
  "ThreeLetterISOLanguageName" in value
    ? value.ThreeLetterISOLanguageName
    : undefined;

/**
 * Structural, with every empty value (none, null, "") the same, a missing key
 * included: the storage drops one without a value. A language is its code: the
 * plugin may describe it with other fields than the server.
 */
export const sameValue = (a: unknown, b: unknown): boolean => {
  if (!hasMeaningfulSettingValue(a) || !hasMeaningfulSettingValue(b)) {
    return !hasMeaningfulSettingValue(a) && !hasMeaningfulSettingValue(b);
  }
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const language = languageOf(left);
  if (language !== undefined) return language === languageOf(right);
  return Object.keys({ ...left, ...right }).every((key) =>
    sameValue(left[key], right[key]),
  );
};

/**
 * The server's free default when it gives one, otherwise the app's. A secret
 * resets to empty. A key the plugin does not declare has no default of its
 * own there, nor one the app applies only locked: what the plugin sends
 * unlocked is ignored (`remotePlaybackQuality`, `sentryEnabled`).
 */
const referenceFor = <K extends SettingKey>(
  key: K,
  entry: DisplayedEntry<K>,
  context: RowContext,
): Settings[K] => {
  if (entry.secret) return undefined as Settings[K];
  const appDefault = defaultFor(key, context.platform) as Settings[K];
  // The receivers this device met are no choice: a reset keeps them, without their qualities.
  if (key === "remotePlaybackQuality") {
    const known = context.settings.remotePlaybackQuality?.known ?? [];
    return { ...(appDefault as RemotePlaybackQuality), known } as Settings[K];
  }
  // Off with the original language, as its writer sets it: Jellyfin plays the
  // default track over it. A locked language stays through a reset.
  if (key === "playDefaultAudioTrack") {
    const { defaultAudioLanguage } = SETTINGS_REGISTRY;
    const language =
      isInternal(defaultAudioLanguage) ||
      context.plugin?.defaultAudioLanguage?.locked
        ? context.settings.defaultAudioLanguage
        : referenceFor("defaultAudioLanguage", defaultAudioLanguage, context);
    if (language?.ThreeLetterISOLanguageName === ORIGINAL_LANGUAGE) {
      return false as Settings[K];
    }
  }
  // A reset to the server's free default would seed it by another road.
  if (entry.plugin?.notDeclared || entry.plugin?.onlyLocked) return appDefault;
  const served = context.plugin?.[key];
  if (!served || served.locked) return appDefault;
  const value = context.normalize(key, served.value);
  return hasMeaningfulSettingValue(value) ? (value as Settings[K]) : appDefault;
};

/** Auto picked for Chromecast is what it plays at with nothing stored. */
const withoutAutoCast = (key: SettingKey, value: unknown): unknown => {
  if (key !== "remotePlaybackQuality") return value;
  const quality = value as RemotePlaybackQuality | undefined;
  return quality?.byKind.cast === AUTO_BITRATE_KEY
    ? { ...quality, byKind: { ...quality.byKind, cast: undefined } }
    : value;
};

export const resolveRow = <K extends SettingKey>(
  key: K,
  context: RowContext,
): RowState<K> => {
  const entry = SETTINGS_REGISTRY[key];
  if (isInternal(entry)) {
    throw new Error(`${key} is internal: ${entry.internal}. No row shows it.`);
  }
  const variant = entry.variants?.[context.platform];

  const visible =
    entry.platforms[context.platform] === true &&
    (!entry.visibleWhen || holds(entry.visibleWhen, context));
  // Read row by row, and only on a key an admin can lock: videoPlayer is each device's own.
  const lockedWith = LOCKED_WITH[key];
  const locked =
    entry.lockable === true &&
    (context.plugin?.[key]?.locked === true ||
      (lockedWith !== undefined &&
        context.plugin?.[lockedWith]?.locked === true));
  const needsNativePlayer = waitsOnNativePlayer(key, context);
  const waitingOn = waitedOn(entry.enabledWhen, context);
  const waiting = needsNativePlayer || waitingOn !== undefined;
  const disabledReason = locked
    ? DISABLED_BY_ADMIN
    : needsNativePlayer
      ? "home.settings.disabled_reasons.needs_native_player"
      : waitingOn
        ? (disabledReasonFor(waitingOn) ?? null)
        : null;

  const control = variant?.control ?? entry.control;
  const value = context.settings[key];
  const referenceValue = referenceFor(key, entry, context);
  const applied = APPLIED[key];
  // A secret the server offers shows with nothing stored: only a stored one,
  // the same key included, is the user's to reset.
  const resettable = entry.secret
    ? context.stored?.[key]
    : withoutAutoCast(key, value);

  return {
    key,
    titleKey: variant?.titleKey ?? entry.titleKey,
    descriptionKey:
      engineNoteFor(key, context) ??
      variant?.descriptionKey ??
      entry.descriptionKey,
    control,
    value,
    appliedValue: applied ? (applied(context) as Settings[K]) : value,
    visible,
    locked,
    disabled: locked || waiting,
    disabledReason,
    canOpen: visible && !locked && !waiting,
    closedChoices: closedChoicesOf(control as SettingControl<unknown>, context),
    referenceValue,
    changed:
      !locked &&
      entry.keptOnReset === undefined &&
      !sameValue(resettable, referenceValue),
    offersOriginalLanguage:
      key === "defaultAudioLanguage" &&
      supportsOriginalAudioLanguage(context.serverVersion),
  };
};

/** The registry's name for the device `Platform` describes. */
export const platformFamilyOf = (platform: {
  readonly OS: string;
  readonly isTV?: boolean;
}): PlatformFamily => {
  const tv = platform.isTV === true;
  if (platform.OS === "android") return tv ? "androidtv" : "android";
  return tv ? "tvos" : "ios";
};

/** The Apple TV's system major version, from `Platform`; null elsewhere or unreadable. */
export const tvosVersionOf = (platform: {
  readonly OS: string;
  readonly isTV?: boolean;
  readonly Version: unknown;
}): number | null => {
  if (platform.OS !== "ios" || platform.isTV !== true) return null;
  const major = Number.parseInt(String(platform.Version), 10);
  return Number.isNaN(major) ? null : major;
};

/** Android's API level, from `Platform`, which gives it as a number; null elsewhere. */
export const androidApiOf = (platform: {
  readonly OS: string;
  readonly Version: unknown;
}): number | null =>
  platform.OS === "android" && typeof platform.Version === "number"
    ? platform.Version
    : null;
