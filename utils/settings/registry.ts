/**
 * Every setting, declared once: its value, its control, its texts, where it
 * shows, what it depends on, whether an admin can lock it, and how the plugin
 * sends it. The compiler holds it to `type Settings`, a test to `defaultValues`.
 *
 * Nothing renders from it yet. While the plugin's generator still reads
 * `utils/atoms/settings.ts`, the type and the defaults stay written there.
 */

import type { OrientationLock } from "expo-screen-orientation";
import {
  AUDIOBOOK_PLAYBACK_RATES,
  AUDIOBOOK_SKIP_BACK_OPTIONS,
  AUDIOBOOK_SKIP_FORWARD_OPTIONS,
  DEFAULT_AUDIOBOOK_PLAYBACK_RATE,
  DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
  DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
} from "@/constants/Audiobooks";
import {
  AUTO_BITRATE_IN_NETWORK_MIN_CHOICES,
  AUTO_BITRATE_RATIO_CHOICES,
  AUTO_BITRATE_TTL_CHOICES,
  BITRATE_DETECTION_TTL_MS,
  DETECTED_BITRATE_RATIO,
  IN_NETWORK_MIN_BITRATE,
} from "@/constants/Bitrate";
import {
  DEFAULT_MUSIC_NORMALIZATION_MODE,
  MUSIC_LOOKAHEAD_COUNTS,
} from "@/constants/Music";
import { DEFAULT_MPV_HWDEC_MODE } from "@/constants/Playback";
import { DEFAULT_STILL_WATCHING_PRESET } from "@/constants/StillWatching";
import type {
  AudioTranscodeMode,
  HomeHeroMediaType,
  HomeHeroSection,
  InactivityTimeout,
  MpvCacheMode,
  MpvHwdecMode,
  MpvVoDriver,
  SegmentSkipMode,
  Settings,
  TVTypographyScale,
  VideoPlayer,
} from "@/utils/atoms/settings";
import { AUTO_BITRATE } from "@/utils/bitrate";
import { NO_REMOTE_QUALITY } from "@/utils/cast/remoteQuality";
import {
  type InternalEntry,
  multiselectOf,
  type Plain,
  type PlatformFamily,
  type RetiredSetting,
  type SettingEntry,
  type SettingKey,
  type SettingsRegistry,
  type SettingValue,
  type ShownOn,
  selectOf,
} from "./types";

/** Why the skip lengths and the default speed stay off the TV for now. */
export const PENDING_TV_PLAYER_PROOF =
  "Not yet proven that every TV player applies it";

/** Why Seerr's address, key and automatic sign-in stay off the TV for now. */
export const PENDING_TV_SEERR_SIGN_IN =
  "No sign-in to Seerr in the TV settings yet; what the plugin sets applies";

const EVERYWHERE: ShownOn = {
  ios: true,
  android: true,
  tvos: true,
  androidtv: true,
};
const phoneOnly = (why: string): ShownOn => ({
  ios: true,
  android: true,
  tvos: why,
  androidtv: why,
});
const tvOnly = (why: string): ShownOn => ({
  ios: why,
  android: why,
  tvos: true,
  androidtv: true,
});

const NO_TOUCH = "A TV has no touch screen";
const NO_MUSIC_PLAYER = "No music player on TV";
const NO_AUDIOBOOK_PLAYER = "No audiobook player on TV";
const NO_PHONE_BACK = "Only a TV remote stops playback with Back";
const TV_DISPLAY = "A TV setting: phones follow the system";
const NO_CAST_SENDER = "A TV does not cast to another screen";
const NO_PHONE_BACKDROP = "The phone home has no backdrop";

const SEGMENT_SKIP = selectOf<SegmentSkipMode>()([
  { value: "none", labelKey: "home.settings.other.segment_skip_none" },
  { value: "ask", labelKey: "home.settings.other.segment_skip_ask" },
  { value: "auto", labelKey: "home.settings.other.segment_skip_auto" },
]);

// The inactivity timeout already names these durations: "1 hour", not "60 min".
const AUTO_BITRATE_TTL_LABELS: Record<
  (typeof AUTO_BITRATE_TTL_CHOICES)[number],
  string
> = {
  15: "home.settings.security.inactivity_timeout.15_minutes",
  30: "home.settings.security.inactivity_timeout.30_minutes",
  60: "home.settings.security.inactivity_timeout.1_hour",
  240: "home.settings.security.inactivity_timeout.4_hours",
  1440: "home.settings.security.inactivity_timeout.24_hours",
};

const SWITCH = { kind: "switch" } as const;

const MPV_ONLY = { kind: "engine", is: "mpv" } as const;

export const SETTINGS_REGISTRY: SettingsRegistry = {
  // Video and audio > Playback
  autoPlayNextEpisode: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.other.auto_play_next_episode",
    searchKey: "home.settings.search.words.auto_play",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  stillWatchingPreset: {
    kind: "enum",
    tsType: "StillWatchingPreset",
    default: DEFAULT_STILL_WATCHING_PRESET,
    control: selectOf<Settings["stillWatchingPreset"]>()([
      { value: "disabled", labelKey: "home.settings.other.disabled" },
      {
        value: "short",
        labelKey: "home.settings.other.still_watching_presets.short",
      },
      {
        value: "default",
        labelKey: "home.settings.other.still_watching_presets.default",
      },
      {
        value: "long",
        labelKey: "home.settings.other.still_watching_presets.long",
      },
      {
        value: "veryLong",
        labelKey: "home.settings.other.still_watching_presets.veryLong",
      },
    ]),
    titleKey: "home.settings.other.still_watching",
    descriptionKey: "home.settings.other.still_watching_hint",
    platforms: EVERYWHERE,
    enabledWhen: { kind: "setting", key: "autoPlayNextEpisode", equals: true },
    scope: "account",
    lockable: true,
  },
  showResumeDialog: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.other.resume_dialog",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  confirmBeforeStoppingPlayback: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.other.confirm_before_stopping_playback",
    platforms: tvOnly(NO_PHONE_BACK),
    scope: "deviceType",
    lockable: true,
  },
  forwardSkipTime: {
    kind: "integer",
    default: 30,
    control: { kind: "stepper", min: 0, max: 60, step: 5, unit: "seconds" },
    titleKey: "home.settings.media_controls.forward_skip_length",
    platforms: phoneOnly(PENDING_TV_PLAYER_PROOF),
    scope: "account",
    lockable: true,
  },
  rewindSkipTime: {
    kind: "integer",
    default: 10,
    control: { kind: "stepper", min: 0, max: 60, step: 5, unit: "seconds" },
    titleKey: "home.settings.media_controls.rewind_length",
    platforms: phoneOnly(PENDING_TV_PLAYER_PROOF),
    scope: "account",
    lockable: true,
  },
  defaultPlaybackSpeed: {
    kind: "decimal",
    default: 1.0,
    control: { kind: "select", source: "playbackSpeeds", unit: "speed" },
    titleKey: "home.settings.other.default_playback_speed",
    platforms: phoneOnly(PENDING_TV_PLAYER_PROOF),
    scope: "account",
    lockable: true,
  },
  defaultVideoOrientation: {
    kind: "enum",
    tsType:
      "(typeof ScreenOrientation.OrientationLock)[keyof typeof ScreenOrientation.OrientationLock]",
    default: 0,
    // The shim types the setting as any; the expo enum holds the choices to its members.
    control: selectOf<OrientationLock>()(
      [
        { value: 0, labelKey: "home.settings.other.orientations.DEFAULT" },
        { value: 3, labelKey: "home.settings.other.orientations.PORTRAIT_UP" },
        { value: 5, labelKey: "home.settings.other.orientations.LANDSCAPE" },
        {
          value: 6,
          labelKey: "home.settings.other.orientations.LANDSCAPE_LEFT",
        },
        {
          value: 7,
          labelKey: "home.settings.other.orientations.LANDSCAPE_RIGHT",
        },
      ],
      {
        values: [1, 2, 4, 8, 9],
        reason:
          "Lock states the system reports, never offered as a choice for the player",
      },
    ),
    titleKey: "home.settings.other.video_orientation",
    searchKey: "home.settings.search.words.orientation",
    platforms: phoneOnly("A TV screen does not rotate"),
    scope: "device",
    lockable: true,
  },
  syncPlayIgnoreWait: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "syncplay.ignore_wait",
    descriptionKey: "syncplay.ignore_wait_setting_hint",
    platforms: EVERYWHERE,
    visibleWhen: { kind: "syncPlay" },
    scope: "device",
    lockable: true,
  },

  // Video and audio > Gestures and controls
  enablePlayerGestures: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.player_gestures",
    descriptionKey:
      "home.settings.gesture_controls.player_gestures_description",
    platforms: phoneOnly(NO_TOUCH),
    scope: "deviceType",
    lockable: true,
  },
  enableHorizontalSwipeSkip: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.horizontal_swipe_skip",
    descriptionKey:
      "home.settings.gesture_controls.horizontal_swipe_skip_description",
    platforms: phoneOnly(NO_TOUCH),
    enabledWhen: { kind: "setting", key: "enablePlayerGestures", equals: true },
    scope: "deviceType",
    lockable: true,
  },
  enableLeftSideBrightnessSwipe: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.left_side_brightness",
    descriptionKey:
      "home.settings.gesture_controls.left_side_brightness_description",
    platforms: phoneOnly(NO_TOUCH),
    enabledWhen: { kind: "setting", key: "enablePlayerGestures", equals: true },
    scope: "deviceType",
    lockable: true,
  },
  enableRightSideVolumeSwipe: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.right_side_volume",
    descriptionKey:
      "home.settings.gesture_controls.right_side_volume_description",
    platforms: phoneOnly(NO_TOUCH),
    enabledWhen: { kind: "setting", key: "enablePlayerGestures", equals: true },
    scope: "deviceType",
    lockable: true,
  },
  enableHoldToSpeed: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.hold_to_speed",
    searchKey: "home.settings.search.words.hold_to_speed",
    descriptionKey: "home.settings.gesture_controls.hold_to_speed_description",
    platforms: phoneOnly(NO_TOUCH),
    enabledWhen: { kind: "setting", key: "enablePlayerGestures", equals: true },
    scope: "deviceType",
    lockable: true,
  },
  holdToSpeedRate: {
    kind: "decimal",
    default: 2.0,
    control: { kind: "select", source: "playbackSpeeds", unit: "speed" },
    titleKey: "home.settings.gesture_controls.hold_to_speed_rate",
    platforms: phoneOnly(NO_TOUCH),
    enabledWhen: { kind: "setting", key: "enableHoldToSpeed", equals: true },
    scope: "deviceType",
    lockable: true,
  },
  enablePinchToZoom: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.pinch_to_zoom",
    descriptionKey: "home.settings.gesture_controls.pinch_to_zoom_description",
    platforms: phoneOnly(NO_TOUCH),
    enabledWhen: { kind: "setting", key: "enablePlayerGestures", equals: true },
    visibleWhen: { kind: "player", is: "native" },
    scope: "deviceType",
    lockable: true,
  },
  enableDoubleTapToSeek: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.double_tap_to_seek",
    descriptionKey:
      "home.settings.gesture_controls.double_tap_to_seek_description",
    platforms: phoneOnly(NO_TOUCH),
    enabledWhen: { kind: "setting", key: "enablePlayerGestures", equals: true },
    visibleWhen: { kind: "player", is: "native" },
    scope: "deviceType",
    lockable: true,
  },
  hideVolumeSlider: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.hide_volume_slider",
    descriptionKey:
      "home.settings.gesture_controls.hide_volume_slider_description",
    platforms: phoneOnly(NO_TOUCH),
    scope: "deviceType",
    lockable: true,
  },
  hideBrightnessSlider: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.gesture_controls.hide_brightness_slider",
    descriptionKey:
      "home.settings.gesture_controls.hide_brightness_slider_description",
    platforms: phoneOnly(NO_TOUCH),
    scope: "deviceType",
    lockable: true,
  },
  disableHapticFeedback: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.other.disable_haptic_feedback",
    searchKey: "home.settings.search.words.haptics",
    platforms: phoneOnly("A TV remote does not vibrate"),
    scope: "device",
    lockable: true,
  },
  safeAreaInControlsEnabled: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.other.safe_area_in_controls",
    searchKey: "home.settings.search.words.safe_area",
    platforms: phoneOnly("A TV screen has no notch or rounded corners"),
    visibleWhen: { kind: "player", is: "classic" },
    scope: "deviceType",
    lockable: true,
  },

  // Video and audio > Quality
  defaultBitrate: {
    kind: "object",
    tsType: "Bitrate",
    default: AUTO_BITRATE,
    control: { kind: "select", source: "bitrates" },
    titleKey: "home.settings.other.default_quality",
    searchKey: "home.settings.search.words.bitrate",
    descriptionKey: "home.settings.quality.description",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
    plugin: {
      wireNote:
        "the plugin sends the bitrate, which the app looks up in PLAYBACK_BITRATES; null is Auto",
    },
  },
  neverTranscodeAtMax: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.quality.never_transcode_at_max",
    descriptionKey: "home.settings.quality.never_transcode_at_max_hint",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
  },
  autoBitrateRatio: {
    kind: "decimal",
    default: DETECTED_BITRATE_RATIO,
    control: {
      kind: "select",
      options: AUTO_BITRATE_RATIO_CHOICES.map((value) => ({ value })),
      unit: "share",
    },
    titleKey: "home.settings.quality.share",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
  },
  autoBitrateTtlMinutes: {
    kind: "integer",
    default: BITRATE_DETECTION_TTL_MS / 60_000,
    control: {
      kind: "select",
      options: AUTO_BITRATE_TTL_CHOICES.map((value) => ({
        value,
        labelKey: AUTO_BITRATE_TTL_LABELS[value],
      })),
      unit: "minutes",
    },
    titleKey: "home.settings.quality.remeasure_after",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
  },
  autoBitrateInNetworkMin: {
    kind: "integer",
    default: IN_NETWORK_MIN_BITRATE,
    control: {
      kind: "select",
      options: AUTO_BITRATE_IN_NETWORK_MIN_CHOICES.map((value) =>
        value === 0
          ? { value, labelKey: "home.settings.quality.in_network_min_none" }
          : { value },
      ),
      unit: "bitrate",
    },
    titleKey: "home.settings.quality.in_network_min",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
  },
  autoBitrateAdapt: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.quality.adapt",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
  },
  remotePlaybackQuality: {
    kind: "object",
    tsType: "RemotePlaybackQuality",
    default: NO_REMOTE_QUALITY,
    control: { kind: "custom", component: "remotePlaybackQuality" },
    titleKey: "home.settings.remote_quality.title",
    searchKey: "home.settings.search.words.remote_quality",
    descriptionKey: "home.settings.remote_quality.description",
    platforms: phoneOnly(NO_CAST_SENDER),
    scope: "device",
    // The plugin declares its byKind.cast alone (plugin #320).
    lockable: true,
    plugin: {
      onlyLocked:
        "It also holds the receivers this device met, which an unlocked value would be written over (#2580)",
    },
  },
  castReceiverChannel: {
    kind: "enum",
    tsType: "CastReceiverChannel | null",
    // No choice: the build's own channel applies.
    default: null,
    control: selectOf<NonNullable<Settings["castReceiverChannel"]>>()([
      { value: "stable", labelKey: "home.settings.cast_receiver.stable" },
      { value: "beta", labelKey: "home.settings.cast_receiver.beta" },
    ]),
    // With no choice it shows the build's channel, which only the native module knows.
    drawnBy: "castReceiver",
    titleKey: "home.settings.cast_receiver.title",
    descriptionKey: "home.settings.cast_receiver.beta_warning",
    platforms: phoneOnly(NO_CAST_SENDER),
    scope: "device",
    lockable: true,
  },

  // Video and audio > Audio and subtitles
  defaultAudioLanguage: {
    kind: "object",
    tsType: "CultureDto | null",
    default: null,
    control: { kind: "select", source: "cultures" },
    titleKey: "home.settings.audio.audio_language",
    platforms: EVERYWHERE,
    write: "media",
    scope: "account",
    lockable: true,
  },
  playDefaultAudioTrack: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.audio.play_default_audio_track",
    platforms: EVERYWHERE,
    write: "media",
    scope: "account",
    lockable: true,
  },
  rememberAudioSelections: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.audio.set_audio_track",
    platforms: EVERYWHERE,
    write: "media",
    scope: "account",
    lockable: true,
  },
  audioTranscodeMode: {
    kind: "enum",
    tsType: "AudioTranscodeMode",
    default: "auto",
    control: selectOf<Plain<AudioTranscodeMode>>()([
      { value: "auto", labelKey: "home.settings.audio.transcode_mode.auto" },
      {
        value: "stereo",
        labelKey: "home.settings.audio.transcode_mode.stereo",
      },
      { value: "5.1", labelKey: "home.settings.audio.transcode_mode.5_1" },
      {
        value: "passthrough",
        labelKey: "home.settings.audio.transcode_mode.passthrough",
      },
    ]),
    titleKey: "home.settings.audio.transcode_mode.title",
    descriptionKey: "home.settings.audio.transcode_mode.description",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
  },
  defaultSubtitleLanguage: {
    kind: "object",
    tsType: "CultureDto | null",
    default: null,
    control: { kind: "select", source: "cultures" },
    titleKey: "home.settings.subtitles.subtitle_language",
    platforms: EVERYWHERE,
    write: "media",
    scope: "account",
    lockable: true,
  },
  subtitleMode: {
    kind: "enum",
    tsType: "SubtitlePlaybackMode",
    default: "Default",
    control: selectOf<Settings["subtitleMode"]>()([
      { value: "Default", labelKey: "home.settings.subtitles.modes.Default" },
      { value: "Smart", labelKey: "home.settings.subtitles.modes.Smart" },
      { value: "Always", labelKey: "home.settings.subtitles.modes.Always" },
      {
        value: "OnlyForced",
        labelKey: "home.settings.subtitles.modes.OnlyForced",
      },
      { value: "None", labelKey: "home.settings.subtitles.modes.None" },
    ]),
    titleKey: "home.settings.subtitles.subtitle_mode",
    platforms: EVERYWHERE,
    write: "media",
    scope: "account",
    lockable: true,
  },
  rememberSubtitleSelections: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.subtitles.set_subtitle_track",
    platforms: EVERYWHERE,
    write: "media",
    scope: "account",
    lockable: true,
  },
  subtitlesOnMute: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.subtitles.subtitles_on_mute",
    descriptionKey: "home.settings.subtitles.subtitles_on_mute_hint",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  subtitlesOnMuteAllowRestart: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.subtitles.subtitles_on_mute_allow_restart",
    descriptionKey:
      "home.settings.subtitles.subtitles_on_mute_allow_restart_hint",
    platforms: EVERYWHERE,
    enabledWhen: { kind: "setting", key: "subtitlesOnMute", equals: true },
    scope: "account",
    lockable: true,
  },
  subtitleSize: {
    kind: "decimal",
    default: 1.0,
    control: { kind: "stepper", min: 0.1, max: 3.0, step: 0.1 },
    titleKey: "home.settings.subtitles.subtitle_size",
    platforms: EVERYWHERE,
    scope: "deviceType",
    lockable: true,
    plugin: {
      wireDefault: 100,
      wireNote: "the app divides a value of 10 or more by 100",
    },
  },
  subtitleMarginY: {
    kind: "integer",
    default: 25,
    control: { kind: "stepper", min: -100, max: 100, step: 5 },
    titleKey: "home.settings.subtitles.subtitle_margin_y",
    platforms: EVERYWHERE,
    scope: "deviceType",
    lockable: true,
  },
  subtitleAlignX: {
    kind: "enum",
    tsType: '"left" | "center" | "right"',
    default: "center",
    control: selectOf<NonNullable<Settings["subtitleAlignX"]>>()([
      { value: "left", labelKey: "home.settings.subtitles.align.left" },
      { value: "center", labelKey: "home.settings.subtitles.align.center" },
      { value: "right", labelKey: "home.settings.subtitles.align.right" },
    ]),
    titleKey: "home.settings.subtitles.subtitle_align_x",
    platforms: EVERYWHERE,
    // ExoPlayer follows the alignment the subtitle file sets.
    visibleWhen: MPV_ONLY,
    scope: "deviceType",
    lockable: true,
  },
  subtitleAlignY: {
    kind: "enum",
    tsType: '"top" | "center" | "bottom"',
    default: "bottom",
    control: selectOf<NonNullable<Settings["subtitleAlignY"]>>()([
      { value: "top", labelKey: "home.settings.subtitles.align.top" },
      { value: "center", labelKey: "home.settings.subtitles.align.center" },
      { value: "bottom", labelKey: "home.settings.subtitles.align.bottom" },
    ]),
    titleKey: "home.settings.subtitles.subtitle_align_y",
    platforms: EVERYWHERE,
    scope: "deviceType",
    lockable: true,
  },
  subtitleBackground: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.subtitles.subtitle_background",
    descriptionKey: "home.settings.subtitles.subtitle_background_hint",
    platforms: EVERYWHERE,
    scope: "deviceType",
    lockable: true,
  },
  subtitleBackgroundOpacity: {
    kind: "integer",
    default: 60,
    control: { kind: "stepper", min: 0, max: 100, step: 5, unit: "percent" },
    titleKey: "home.settings.subtitles.subtitle_background_opacity",
    platforms: EVERYWHERE,
    enabledWhen: { kind: "setting", key: "subtitleBackground", equals: true },
    scope: "deviceType",
    lockable: true,
  },
  subtitleBackgroundPadding: {
    kind: "integer",
    default: 8,
    control: { kind: "stepper", min: 0, max: 30, step: 1 },
    titleKey: "home.settings.subtitles.subtitle_background_padding",
    platforms: EVERYWHERE,
    // ExoPlayer draws the background without one.
    visibleWhen: MPV_ONLY,
    enabledWhen: { kind: "setting", key: "subtitleBackground", equals: true },
    scope: "deviceType",
    lockable: true,
  },
  subtitleFont: {
    kind: "text",
    default: "System",
    control: { kind: "select", source: "subtitleFonts" },
    titleKey: "home.settings.subtitles.subtitle_font",
    platforms: EVERYWHERE,
    scope: "deviceType",
    lockable: true,
  },
  subtitleColor: {
    kind: "text",
    default: "#FFFFFF",
    control: { kind: "select", source: "subtitleColors" },
    titleKey: "home.settings.subtitles.subtitle_color",
    platforms: EVERYWHERE,
    scope: "deviceType",
    lockable: true,
  },
  openSubtitlesEnabled: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.plugins.opensubtitles_enabled",
    descriptionKey: "home.settings.plugins.opensubtitles_enabled_hint",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  openSubtitlesApiKey: {
    kind: "text",
    default: undefined,
    control: {
      kind: "text",
      placeholderKey:
        "home.settings.subtitles.opensubtitles_api_key_placeholder",
    },
    titleKey: "home.settings.subtitles.opensubtitles_api_key",
    descriptionKey: "home.settings.subtitles.opensubtitles_hint",
    platforms: EVERYWHERE,
    secret: true,
    scope: "account",
    lockable: true,
  },

  // Video and audio > Segment skip
  skipIntro: {
    kind: "enum",
    tsType: "SegmentSkipMode",
    default: "ask",
    control: SEGMENT_SKIP,
    titleKey: "home.settings.other.skip_intro",
    descriptionKey: "home.settings.other.skip_intro_description",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  skipOutro: {
    kind: "enum",
    tsType: "SegmentSkipMode",
    default: "ask",
    control: SEGMENT_SKIP,
    titleKey: "home.settings.other.skip_outro",
    descriptionKey: "home.settings.other.skip_outro_description",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  skipRecap: {
    kind: "enum",
    tsType: "SegmentSkipMode",
    default: "ask",
    control: SEGMENT_SKIP,
    titleKey: "home.settings.other.skip_recap",
    descriptionKey: "home.settings.other.skip_recap_description",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  skipCommercial: {
    kind: "enum",
    tsType: "SegmentSkipMode",
    default: "ask",
    control: SEGMENT_SKIP,
    titleKey: "home.settings.other.skip_commercial",
    descriptionKey: "home.settings.other.skip_commercial_description",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  skipPreview: {
    kind: "enum",
    tsType: "SegmentSkipMode",
    default: "ask",
    control: SEGMENT_SKIP,
    titleKey: "home.settings.other.skip_preview",
    descriptionKey: "home.settings.other.skip_preview_description",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },

  // Video and audio > Music
  preferLocalAudio: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.music.prefer_downloaded",
    platforms: phoneOnly(NO_MUSIC_PLAYER),
    scope: "device",
    lockable: true,
  },
  musicNormalizationMode: {
    kind: "enum",
    tsType: "MusicNormalizationMode",
    default: DEFAULT_MUSIC_NORMALIZATION_MODE,
    control: selectOf<Settings["musicNormalizationMode"]>()([
      { value: "off", labelKey: "home.settings.music.normalization_off" },
      { value: "track", labelKey: "home.settings.music.normalization_track" },
      { value: "album", labelKey: "home.settings.music.normalization_album" },
    ]),
    titleKey: "home.settings.music.normalization",
    descriptionKey: "home.settings.music.normalization_hint",
    platforms: phoneOnly(NO_MUSIC_PLAYER),
    scope: "account",
    lockable: true,
  },
  audioLookaheadEnabled: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.music.lookahead_enabled",
    platforms: phoneOnly(NO_MUSIC_PLAYER),
    scope: "device",
    lockable: true,
  },
  audioLookaheadCount: {
    kind: "integer",
    default: 1,
    control: {
      kind: "select",
      options: MUSIC_LOOKAHEAD_COUNTS.map((value) => ({ value })),
      unit: "songs",
    },
    titleKey: "home.settings.music.lookahead_count",
    platforms: phoneOnly(NO_MUSIC_PLAYER),
    enabledWhen: {
      kind: "setting",
      key: "audioLookaheadEnabled",
      equals: true,
    },
    scope: "device",
    lockable: true,
  },
  audioMaxCacheSizeMB: {
    kind: "integer",
    default: 500,
    control: { kind: "select", source: "musicCacheSizes", unit: "megabytes" },
    titleKey: "home.settings.music.max_cache_size",
    platforms: phoneOnly(NO_MUSIC_PLAYER),
    scope: "device",
    lockable: true,
  },

  // Video and audio > Audiobooks (#2532)
  audiobookSkipBackSeconds: {
    kind: "integer",
    default: DEFAULT_AUDIOBOOK_SKIP_BACK_SECONDS,
    control: {
      kind: "select",
      options: AUDIOBOOK_SKIP_BACK_OPTIONS.map((value) => ({ value })),
      unit: "seconds",
    },
    titleKey: "audiobooks.settings.skip_back",
    platforms: phoneOnly(NO_AUDIOBOOK_PLAYER),
    scope: "account",
    lockable: true,
  },
  audiobookSkipForwardSeconds: {
    kind: "integer",
    default: DEFAULT_AUDIOBOOK_SKIP_FORWARD_SECONDS,
    control: {
      kind: "select",
      options: AUDIOBOOK_SKIP_FORWARD_OPTIONS.map((value) => ({ value })),
      unit: "seconds",
    },
    titleKey: "audiobooks.settings.skip_forward",
    platforms: phoneOnly(NO_AUDIOBOOK_PLAYER),
    scope: "account",
    lockable: true,
  },
  audiobookPlaybackRate: {
    kind: "decimal",
    default: DEFAULT_AUDIOBOOK_PLAYBACK_RATE,
    control: {
      kind: "select",
      options: AUDIOBOOK_PLAYBACK_RATES.map((value) => ({ value })),
      unit: "speed",
    },
    titleKey: "playback_speed.title",
    platforms: phoneOnly(NO_AUDIOBOOK_PLAYER),
    scope: "account",
    lockable: true,
  },
  audiobookAutoRewind: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "audiobooks.settings.auto_rewind",
    descriptionKey: "audiobooks.settings.auto_rewind_hint",
    platforms: phoneOnly(NO_AUDIOBOOK_PLAYER),
    scope: "account",
    lockable: true,
  },
  audiobookCacheNextPart: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "audiobooks.settings.cache_next_part",
    platforms: phoneOnly(NO_AUDIOBOOK_PLAYER),
    // The cache is this device's, as the music look-ahead's is.
    scope: "device",
    lockable: true,
  },

  // Personalization > Home
  showHeroCarousel: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.appearance.show_hero_carousel",
    descriptionKey: "home.settings.appearance.show_hero_carousel_hint",
    platforms: EVERYWHERE,
    scope: "deviceType",
    lockable: true,
  },
  hiddenHomeHeroSections: {
    kind: "list",
    tsType: "HomeHeroSection[]",
    default: [],
    control: multiselectOf<HomeHeroSection[]>()([
      { value: "continueWatching", labelKey: "home.continue_watching" },
      { value: "nextUp", labelKey: "home.next_up" },
      { value: "recentlyAdded", labelKey: "home.recently_added" },
    ]),
    titleKey: "home.settings.appearance.hero_sections",
    platforms: phoneOnly("The TV carousel has no filters yet"),
    enabledWhen: { kind: "setting", key: "showHeroCarousel", equals: true },
    scope: "account",
    lockable: true,
  },
  hiddenHomeHeroMediaTypes: {
    kind: "list",
    tsType: "HomeHeroMediaType[]",
    default: [],
    control: multiselectOf<HomeHeroMediaType[]>()([
      { value: "movie", labelKey: "common.movies" },
      { value: "tv", labelKey: "home.hero.tv_shows" },
    ]),
    titleKey: "home.settings.appearance.hero_media_types",
    platforms: phoneOnly("The TV carousel has no filters yet"),
    enabledWhen: { kind: "setting", key: "showHeroCarousel", equals: true },
    scope: "account",
    lockable: true,
  },
  mergeNextUpAndContinueWatching: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.appearance.merge_next_up_continue_watching",
    descriptionKey:
      "home.settings.appearance.merge_next_up_continue_watching_hint",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  useEpisodeImagesForNextUp: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.appearance.use_episode_images_next_up",
    descriptionKey: "home.settings.appearance.use_episode_images_next_up_hint",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  showUpcomingOnHome: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.appearance.show_upcoming_on_home",
    descriptionKey: "home.settings.appearance.show_upcoming_on_home_hint",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  showHomeBackdrop: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.appearance.show_home_backdrop",
    platforms: tvOnly(NO_PHONE_BACKDROP),
    scope: "deviceType",
    lockable: true,
  },

  // Personalization > Interface
  preferedLanguage: {
    kind: "text",
    default: undefined,
    control: { kind: "select", source: "appLanguages" },
    titleKey: "home.settings.languages.app_language",
    searchKey: "home.settings.search.words.language",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
  },
  hiddenLibraries: {
    kind: "list",
    tsType: "string[]",
    default: [],
    control: { kind: "multiselect", source: "libraries" },
    titleKey: "home.settings.other.hide_libraries",
    descriptionKey: "home.settings.other.select_libraries_you_want_to_hide",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  tabBarLibrary: {
    kind: "object",
    tsType: "TabBarLibrary | null",
    default: null,
    control: { kind: "select", source: "tabBarLibraries" },
    titleKey: "home.settings.other.tab_bar_library",
    descriptionKey: "home.settings.other.tab_bar_library_hint",
    platforms: phoneOnly("The TV bar has no tab for a library"),
    scope: "account",
    lockable: "Each user picks the library of their own tab bar",
    plugin: {
      notDeclared: "Each user picks the library of their own tab bar",
    },
  },
  hideWatchlistsTab: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.plugins.streamystats.hide_watchlists_tab",
    platforms: EVERYWHERE,
    enabledWhen: { kind: "settingFilled", key: "streamyStatsServerUrl" },
    scope: "account",
    lockable: true,
  },
  showCustomMenuLinks: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.other.show_custom_menu_links",
    descriptionKey: "home.settings.other.show_custom_menu_links_hint",
    platforms: phoneOnly("The TV has no menu for custom links"),
    scope: "account",
    lockable: true,
  },
  hideRemoteSessionButton: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.appearance.hide_remote_session_button",
    descriptionKey: "home.settings.appearance.hide_remote_session_button_hint",
    platforms: phoneOnly("The TV home has no remote session button"),
    scope: "deviceType",
    lockable: true,
  },
  tvTypographyScale: {
    kind: "enum",
    tsType: "TVTypographyScale",
    default: "default",
    control: selectOf<Plain<TVTypographyScale>>()([
      {
        value: "small",
        labelKey: "home.settings.appearance.display_size_small",
      },
      {
        value: "default",
        labelKey: "home.settings.appearance.display_size_default",
      },
      {
        value: "large",
        labelKey: "home.settings.appearance.display_size_large",
      },
      {
        value: "extraLarge",
        labelKey: "home.settings.appearance.display_size_extra_large",
      },
    ]),
    titleKey: "home.settings.appearance.display_size",
    platforms: tvOnly(TV_DISPLAY),
    scope: "device",
    lockable: true,
  },
  showSeriesPosterOnEpisode: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.appearance.show_series_poster_on_episode",
    platforms: tvOnly("Only the TV episode page has room for the poster"),
    scope: "deviceType",
    lockable: true,
  },
  tvThemeMusicEnabled: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.appearance.theme_music",
    platforms: tvOnly("Only the TV plays theme music"),
    scope: "deviceType",
    lockable: true,
  },

  // Personalization > Downloads
  showDownloadLiveActivity: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.appearance.download_live_activity",
    descriptionKey: "home.settings.appearance.download_live_activity_hint",
    platforms: {
      ios: true,
      android: "Live Activities are an iOS feature",
      tvos: "No downloads on TV",
      androidtv: "No downloads on TV",
    },
    scope: "device",
    lockable: true,
  },

  // Connections > Integrations
  seerrServerUrl: {
    kind: "text",
    default: undefined,
    control: {
      kind: "text",
      placeholderKey: "home.settings.plugins.seerr.server_url_placeholder",
    },
    titleKey: "home.settings.plugins.seerr.server_url",
    searchKey: "home.settings.search.words.seerr",
    descriptionKey: "home.settings.plugins.seerr.server_url_hint",
    platforms: phoneOnly(PENDING_TV_SEERR_SIGN_IN),
    scope: "account",
    lockable: true,
    plugin: { wireNames: ["jellyseerrServerUrl", "seerr.serverUrl"] },
  },
  seerrApiKey: {
    kind: "text",
    default: undefined,
    control: {
      kind: "text",
      placeholderKey: "home.settings.plugins.seerr.api_key_placeholder",
    },
    titleKey: "home.settings.plugins.seerr.api_key",
    descriptionKey: "home.settings.plugins.seerr.api_key_hint",
    platforms: phoneOnly(PENDING_TV_SEERR_SIGN_IN),
    secret: true,
    scope: "account",
    lockable: true,
    plugin: { wireNames: ["jellyseerrApiKey", "seerr.apiKey"] },
  },
  autoLoginSeerr: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.plugins.seerr.auto_login_title",
    descriptionKey: "home.settings.plugins.seerr.auto_login_description",
    platforms: phoneOnly(PENDING_TV_SEERR_SIGN_IN),
    scope: "account",
    lockable: true,
    plugin: { wireNames: ["autoLoginJellyseerr", "seerr.autoLogin"] },
  },
  streamyStatsServerUrl: {
    kind: "text",
    default: "",
    control: {
      kind: "text",
      placeholderKey:
        "home.settings.plugins.streamystats.server_url_placeholder",
    },
    titleKey: "home.settings.plugins.streamystats.url",
    descriptionKey:
      "home.settings.plugins.streamystats.streamystats_search_hint",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  streamyStatsMovieRecommendations: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.plugins.streamystats.enable_movie_recommendations",
    platforms: EVERYWHERE,
    enabledWhen: { kind: "settingFilled", key: "streamyStatsServerUrl" },
    scope: "account",
    lockable: true,
  },
  streamyStatsSeriesRecommendations: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey:
      "home.settings.plugins.streamystats.enable_series_recommendations",
    platforms: EVERYWHERE,
    enabledWhen: { kind: "settingFilled", key: "streamyStatsServerUrl" },
    scope: "account",
    lockable: true,
  },
  streamyStatsPromotedWatchlists: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.plugins.streamystats.enable_promoted_watchlists",
    platforms: EVERYWHERE,
    enabledWhen: { kind: "settingFilled", key: "streamyStatsServerUrl" },
    scope: "account",
    lockable: true,
  },
  marlinServerUrl: {
    kind: "text",
    default: "",
    control: {
      kind: "text",
      placeholderKey:
        "home.settings.plugins.marlin_search.server_url_placeholder",
    },
    titleKey: "home.settings.plugins.marlin_search.url",
    descriptionKey: "home.settings.plugins.marlin_search.marlin_search_hint",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  searchEngine: {
    kind: "enum",
    tsType: '"Marlin" | "Jellyfin" | "Streamystats"',
    default: "Jellyfin",
    control: selectOf<Settings["searchEngine"]>()([
      { value: "Jellyfin", name: "Jellyfin" },
      // Asked without an address, either answers every search with nothing.
      {
        value: "Marlin",
        name: "Marlin",
        enabledWhen: { kind: "settingFilled", key: "marlinServerUrl" },
      },
      {
        value: "Streamystats",
        name: "Streamystats",
        enabledWhen: { kind: "settingFilled", key: "streamyStatsServerUrl" },
      },
    ]),
    titleKey: "home.settings.plugins.search_engine",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  useKefinTweaks: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.plugins.kefinTweaks.watchlist_enabler",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },
  wikidataAwardsEnabled: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.plugins.wikidata_awards",
    descriptionKey: "home.settings.plugins.wikidata_awards_hint",
    platforms: EVERYWHERE,
    scope: "account",
    lockable: true,
  },

  // Advanced > Video player
  videoPlayer: {
    kind: "enum",
    tsType: "VideoPlayer",
    // Unset on purpose: getActiveVideoPlayer resolves it, so installs that
    // never chose keep following the platform's default.
    default: undefined,
    control: selectOf<VideoPlayer>()(
      [
        { value: 2, labelKey: "home.settings.video_player.native" },
        { value: 0, labelKey: "home.settings.video_player.classic" },
      ],
      { values: [1], reason: "ExoPlayer ships for Android TV only" },
    ),
    titleKey: "home.settings.video_player.title",
    descriptionKey: "home.settings.video_player.native_note",
    variants: {
      androidtv: {
        titleKey: "home.settings.video_player.engine",
        descriptionKey: "home.settings.video_player.exoplayer_note",
        control: selectOf<VideoPlayer>()(
          [
            { value: 0, labelKey: "home.settings.video_player.mpv" },
            { value: 1, labelKey: "home.settings.video_player.exoplayer" },
          ],
          {
            values: [2],
            reason:
              "On Android TV the native player is its own switch, nativeVideoPlayerAndroidTV",
          },
        ),
      },
    },
    platforms: {
      ios: true,
      android: true,
      tvos: "Apple TV picks its player with nativeVideoPlayerTV",
      androidtv: true,
    },
    scope: "device",
    lockable: "Each device picks its own player",
    plugin: { notDeclared: "Each device picks its own player" },
  },
  nativeVideoPlayerTV: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.video_player.native_apple_tv",
    descriptionKey: "home.settings.video_player.native_tv_note",
    platforms: {
      ios: "The phone picks its player with videoPlayer",
      android: "The phone picks its player with videoPlayer",
      tvos: true,
      androidtv: "Android TV has its own switch, nativeVideoPlayerAndroidTV",
    },
    enabledWhen: { kind: "tvosVersion", atLeast: 26 },
    scope: "device",
    lockable: true,
  },
  nativeVideoPlayerAndroidTV: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.video_player.native_tv",
    descriptionKey: "home.settings.video_player.native_android_tv_note",
    platforms: {
      ios: "The phone picks its player with videoPlayer",
      android: "The phone picks its player with videoPlayer",
      tvos: "Apple TV has its own switch, nativeVideoPlayerTV",
      androidtv: true,
    },
    scope: "device",
    lockable: true,
  },
  mpvCacheEnabled: {
    kind: "enum",
    tsType: "MpvCacheMode",
    default: "auto",
    control: selectOf<MpvCacheMode>()([
      { value: "auto", labelKey: "home.settings.buffer.cache_auto" },
      { value: "yes", labelKey: "home.settings.buffer.cache_yes" },
      { value: "no", labelKey: "home.settings.buffer.cache_no" },
    ]),
    titleKey: "home.settings.buffer.cache_mode",
    platforms: EVERYWHERE,
    visibleWhen: MPV_ONLY,
    scope: "device",
    lockable: true,
  },
  mpvCacheSeconds: {
    kind: "integer",
    default: 10,
    control: { kind: "stepper", min: 5, max: 120, step: 5, unit: "seconds" },
    titleKey: "home.settings.buffer.buffer_duration",
    platforms: EVERYWHERE,
    visibleWhen: MPV_ONLY,
    scope: "device",
    lockable: true,
  },
  mpvDemuxerMaxBytes: {
    kind: "integer",
    default: 150,
    // 2 GB Android TV boxes swap during 4K HDR playback with the larger budget.
    platformDefaults: { androidtv: 75 },
    control: {
      kind: "stepper",
      min: 50,
      max: 500,
      step: 25,
      unit: "megabytes",
    },
    titleKey: "home.settings.buffer.max_cache_size",
    platforms: EVERYWHERE,
    visibleWhen: MPV_ONLY,
    scope: "device",
    lockable: true,
  },
  mpvDemuxerMaxBackBytes: {
    kind: "integer",
    default: 50,
    platformDefaults: { androidtv: 30 },
    control: {
      kind: "stepper",
      min: 25,
      max: 200,
      step: 25,
      unit: "megabytes",
    },
    titleKey: "home.settings.buffer.max_backward_cache",
    platforms: EVERYWHERE,
    visibleWhen: MPV_ONLY,
    scope: "device",
    lockable: true,
  },
  mpvVoDriver: {
    kind: "enum",
    tsType: "MpvVoDriver",
    default: "gpu-next",
    control: selectOf<MpvVoDriver>()([
      { value: "gpu-next", labelKey: "home.settings.vo_driver.gpu_next" },
      { value: "gpu", labelKey: "home.settings.vo_driver.gpu" },
    ]),
    titleKey: "home.settings.vo_driver.vo_mode",
    platforms: {
      ios: "Only the Android build of mpv offers a choice of video output",
      android: true,
      tvos: "Only the Android build of mpv offers a choice of video output",
      androidtv: true,
    },
    visibleWhen: MPV_ONLY,
    scope: "device",
    lockable: true,
  },
  mpvHwdecMode: {
    kind: "enum",
    tsType: "MpvHwdecMode",
    default: DEFAULT_MPV_HWDEC_MODE,
    control: selectOf<MpvHwdecMode>()([
      { value: "auto", labelKey: "home.settings.video_decoding.auto" },
      { value: "copy", labelKey: "home.settings.video_decoding.copy" },
      { value: "direct", labelKey: "home.settings.video_decoding.direct" },
    ]),
    titleKey: "home.settings.video_decoding.mode",
    descriptionKey: "home.settings.video_decoding.hint",
    platforms: {
      ios: "Only the Android build of mpv can copy its frames or not",
      android: true,
      tvos: "Only the Android build of mpv can copy its frames or not",
      androidtv: "A TV never copies its frames",
    },
    visibleWhen: MPV_ONLY,
    scope: "device",
    lockable: true,
  },
  matchRefreshRate: {
    kind: "boolean",
    default: false,
    control: SWITCH,
    titleKey: "home.settings.video_player.match_refresh_rate",
    descriptionKey: "home.settings.video_player.match_refresh_rate_note",
    platforms: {
      ios: "Only Android TV switches the display's refresh rate",
      android: "Only Android TV switches the display's refresh rate",
      tvos: "Apple TV matches the frame rate in its own settings",
      androidtv: true,
    },
    // Only the native player reads the content's frame rate.
    visibleWhen: { kind: "player", is: "native" },
    scope: "device",
    lockable: true,
  },

  // Advanced > Logs and diagnostics
  sentryEnabled: {
    kind: "boolean",
    default: true,
    control: SWITCH,
    titleKey: "home.settings.plugins.crash_reports",
    searchKey: "home.settings.search.words.crash_reports",
    descriptionKey: "home.settings.plugins.crash_reports_hint",
    platforms: EVERYWHERE,
    scope: "device",
    lockable: true,
    keptOnReset: "Turned off, a reset would turn them on without asking",
    plugin: {
      onlyLocked:
        "Crash reports are the user's consent: only the user or an admin lock changes it",
    },
  },

  // Account
  inactivityTimeout: {
    kind: "enum",
    tsType: "InactivityTimeout",
    default: 0,
    control: selectOf<InactivityTimeout>()([
      {
        value: 0,
        labelKey: "home.settings.security.inactivity_timeout.disabled",
      },
      {
        value: 60000,
        labelKey: "home.settings.security.inactivity_timeout.1_minute",
      },
      {
        value: 300000,
        labelKey: "home.settings.security.inactivity_timeout.5_minutes",
      },
      {
        value: 900000,
        labelKey: "home.settings.security.inactivity_timeout.15_minutes",
      },
      {
        value: 1800000,
        labelKey: "home.settings.security.inactivity_timeout.30_minutes",
      },
      {
        value: 3600000,
        labelKey: "home.settings.security.inactivity_timeout.1_hour",
      },
      {
        value: 14400000,
        labelKey: "home.settings.security.inactivity_timeout.4_hours",
      },
      {
        value: 86400000,
        labelKey: "home.settings.security.inactivity_timeout.24_hours",
      },
    ]),
    titleKey: "home.settings.security.inactivity_timeout.title",
    platforms: tvOnly("A phone locks itself; only a shared TV signs out"),
    scope: "device",
    lockable: true,
  },

  // Internal: kept in the settings, set somewhere else than a settings row.
  home: {
    kind: "object",
    tsType: "Home | null",
    default: null,
    internal: "The home layout the admin sets in the plugin, not the user",
    scope: "account",
    lockable: true,
  },
  libraryOptions: {
    kind: "object",
    tsType: "LibraryOptions",
    default: {
      display: "list",
      cardStyle: "detailed",
      imageStyle: "cover",
      showTitles: true,
      showStats: true,
    },
    internal: "Set from the Libraries tab's own options sheet",
    scope: "deviceType",
    lockable: true,
  },
  playbackSpeedPerMedia: {
    kind: "object",
    tsType: "Record<string, number>",
    default: {},
    internal: "The player fills it when the speed changes for one item",
    scope: "account",
    lockable: "A map the player fills, not a choice",
    plugin: { notDeclared: "A map the player fills, not a choice" },
  },
  playbackSpeedPerShow: {
    kind: "object",
    tsType: "Record<string, number>",
    default: {},
    internal: "The player fills it when the speed changes for one show",
    scope: "account",
    lockable: "A map the player fills, not a choice",
    plugin: { notDeclared: "A map the player fills, not a choice" },
  },
};

/** Keys the app no longer has, served by the plugin to the 0.55 apps still in use. */
export const RETIRED_SETTINGS: readonly RetiredSetting[] = [
  {
    key: "enableH265ForChromecast",
    default: false,
    reason:
      "0.56 casts through Jellyfin's own receiver; 0.55 still builds its Chromecast profile from it",
  },
  {
    key: "maxAutoPlayEpisodeCount",
    default: 3,
    reason:
      "0.56 replaced it with stillWatchingPreset and reads it only to carry it over",
  },
];

export const isInternal = <K extends SettingKey>(
  entry: SettingEntry<K>,
): entry is InternalEntry<K> => "internal" in entry;

/** The value a platform starts from. */
export const defaultFor = <K extends SettingKey>(
  key: K,
  platform: PlatformFamily,
): SettingValue<K> => {
  const entry: SettingEntry<K> = SETTINGS_REGISTRY[key];
  const own = entry.platformDefaults?.[platform];
  return own === undefined ? entry.default : own;
};
