/**
 * The table of contents of the settings: sections, their pages, the pages'
 * groups and rows, then the account. It reads as the screens will.
 *
 * A row is a setting key, or one of the rows below that have no setting
 * (actions, links, pieces made by hand), placed here so the home screen and the
 * search find them too.
 */
import { isInternal, SETTINGS_REGISTRY } from "./registry";
import type {
  PageId,
  PlatformFamily,
  SectionId,
  SettingEntry,
  SettingKey,
  ShownOn,
} from "./types";

export type KeylessRowId =
  | "last-measure"
  | "measure-now"
  | "subtitle-preview"
  | "current-server"
  | "custom-headers"
  | "local-network"
  | "seerr-headers"
  | "streamystats-docs"
  | "streamystats-disable"
  | "streamystats-headers"
  | "marlin-docs"
  | "marlin-headers"
  | "refresh-plugin-settings"
  | "server-notifications"
  | "storage-usage"
  | "downloaded-files"
  | "music-cache"
  | "image-cache"
  | "audiobook-downloads"
  | "clear-cache"
  | "logs"
  | "app-version"
  | "intro"
  | "reset-intro"
  | "user-info"
  | "switch-user"
  | "quick-connect"
  | "pair-tv"
  | "log-out";

export interface KeylessRow {
  readonly titleKey: string;
  readonly descriptionKey?: string;
  /** Words people look for it by that its texts do not have, comma separated. */
  readonly searchKey?: string;
  /** Whose it is, a proper name, when its group has no title to say it. */
  readonly of?: string;
  /** `link` opens a screen, `action` does something, `custom` is drawn by hand. */
  readonly kind: "link" | "action" | "custom";
  readonly platforms: ShownOn;
}

export type LayoutRow = SettingKey | KeylessRowId;

export interface LayoutGroup {
  readonly id: string;
  readonly titleKey?: string;
  /** A proper name, shown as written in every language. */
  readonly name?: string;
  readonly descriptionKey?: string;
  readonly rows: readonly LayoutRow[];
}

export interface LayoutPage {
  readonly id: PageId;
  readonly titleKey: string;
  readonly groups: readonly LayoutGroup[];
}

export interface LayoutSection {
  readonly id: SectionId;
  readonly titleKey: string;
  readonly pages: readonly LayoutPage[];
}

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

const NO_TV_INTRO = "A TV has no intro";

export const KEYLESS_ROWS: Readonly<Record<KeylessRowId, KeylessRow>> = {
  "last-measure": {
    titleKey: "home.settings.quality.last_measure",
    kind: "custom",
    platforms: EVERYWHERE,
  },
  "measure-now": {
    titleKey: "home.settings.quality.measure_now",
    kind: "action",
    platforms: EVERYWHERE,
  },
  "subtitle-preview": {
    titleKey: "home.settings.subtitles.preview_title",
    kind: "custom",
    platforms: phoneOnly("No subtitle preview in the TV settings"),
  },
  "current-server": {
    titleKey: "home.settings.network.current_server",
    kind: "custom",
    platforms: EVERYWHERE,
  },
  "custom-headers": {
    titleKey: "custom_headers.title",
    descriptionKey: "custom_headers.description",
    kind: "link",
    platforms: EVERYWHERE,
  },
  "local-network": {
    titleKey: "home.settings.network.local_network",
    searchKey: "home.settings.search.words.local_network",
    kind: "link",
    platforms: phoneOnly("A TV does not move between networks"),
  },
  "seerr-headers": {
    titleKey: "custom_headers.title",
    of: "Seerr",
    descriptionKey: "custom_headers.integration_description",
    kind: "custom",
    platforms: tvOnly("A phone draws them in Seerr's sign-in"),
  },
  "streamystats-docs": {
    titleKey: "home.settings.plugins.streamystats.read_more_about_streamystats",
    kind: "link",
    platforms: phoneOnly("A TV has no browser to open it in"),
  },
  "streamystats-disable": {
    titleKey: "home.settings.plugins.streamystats.disable_streamystats",
    kind: "action",
    platforms: EVERYWHERE,
  },
  "streamystats-headers": {
    titleKey: "custom_headers.title",
    of: "Streamystats",
    descriptionKey: "custom_headers.integration_description",
    kind: "custom",
    platforms: EVERYWHERE,
  },
  "marlin-docs": {
    titleKey: "home.settings.plugins.marlin_search.read_more_about_marlin",
    kind: "link",
    platforms: phoneOnly("A TV has no browser to open it in"),
  },
  "marlin-headers": {
    titleKey: "custom_headers.title",
    of: "Marlin",
    descriptionKey: "custom_headers.integration_description",
    kind: "custom",
    platforms: EVERYWHERE,
  },
  "refresh-plugin-settings": {
    titleKey: "home.settings.plugins.streamystats.refresh_from_server",
    kind: "action",
    platforms: EVERYWHERE,
  },
  "server-notifications": {
    titleKey: "home.settings.notifications.title",
    kind: "link",
    platforms: phoneOnly("No notifications on TV"),
  },
  "storage-usage": {
    titleKey: "home.settings.storage.storage_title",
    kind: "custom",
    platforms: EVERYWHERE,
  },
  "downloaded-files": {
    titleKey: "home.settings.storage.delete_all_downloaded_files",
    kind: "action",
    platforms: phoneOnly("No downloads on TV"),
  },
  "music-cache": {
    titleKey: "home.settings.storage.music_cache_title",
    descriptionKey: "home.settings.storage.music_cache_description",
    kind: "action",
    platforms: phoneOnly("No music player on TV"),
  },
  "image-cache": {
    titleKey: "home.settings.storage.clear_cache",
    descriptionKey: "home.settings.storage.clear_cache_description",
    kind: "action",
    platforms: phoneOnly("The TV clears all its cache at once"),
  },
  "audiobook-downloads": {
    titleKey: "audiobooks.settings.delete_downloads",
    kind: "action",
    platforms: phoneOnly("No audiobooks on TV"),
  },
  "clear-cache": {
    titleKey: "home.settings.storage.clear_all_cache",
    kind: "action",
    platforms: tvOnly(
      "A phone clears its images, its music cache and its downloads, each on its own",
    ),
  },
  logs: {
    titleKey: "home.settings.logs.logs_title",
    kind: "link",
    platforms: EVERYWHERE,
  },
  "app-version": {
    titleKey: "home.settings.user_info.app_version",
    kind: "custom",
    platforms: EVERYWHERE,
  },
  intro: {
    titleKey: "home.settings.intro.show_intro",
    kind: "action",
    platforms: phoneOnly(NO_TV_INTRO),
  },
  "reset-intro": {
    titleKey: "home.settings.intro.reset_intro",
    kind: "action",
    platforms: phoneOnly(NO_TV_INTRO),
  },
  "user-info": {
    titleKey: "home.settings.user_info.user_info_title",
    kind: "custom",
    platforms: EVERYWHERE,
  },
  "switch-user": {
    titleKey: "home.settings.switch_user.title",
    kind: "link",
    platforms: tvOnly(
      "A phone switches account from the login screen until the account manager comes",
    ),
  },
  "quick-connect": {
    titleKey: "home.settings.quick_connect.quick_connect_title",
    kind: "action",
    platforms: phoneOnly("A TV shows the code, a phone authorizes it"),
  },
  "pair-tv": {
    titleKey: "companion_login.title",
    searchKey: "home.settings.search.words.pair_tv",
    kind: "link",
    platforms: phoneOnly("Only a phone pairs a TV"),
  },
  "log-out": {
    titleKey: "home.settings.log_out_button",
    searchKey: "home.settings.search.words.log_out",
    kind: "action",
    platforms: EVERYWHERE,
  },
};

export const SETTINGS_LAYOUT: {
  readonly sections: readonly LayoutSection[];
  readonly account: LayoutPage;
} = {
  sections: [
    {
      id: "video-audio",
      titleKey: "home.settings.sections.video_audio",
      pages: [
        {
          id: "playback",
          titleKey: "home.settings.pages.playback",
          groups: [
            {
              id: "up-next",
              rows: [
                "autoPlayNextEpisode",
                "stillWatchingPreset",
                "showResumeDialog",
                "confirmBeforeStoppingPlayback",
              ],
            },
            {
              id: "skip-speed",
              titleKey: "home.settings.media_controls.media_controls_title",
              rows: [
                "forwardSkipTime",
                "rewindSkipTime",
                "defaultPlaybackSpeed",
              ],
            },
            { id: "display", rows: ["defaultVideoOrientation"] },
            {
              id: "syncplay",
              titleKey: "syncplay.title",
              rows: ["syncPlayIgnoreWait"],
            },
          ],
        },
        {
          id: "gestures",
          titleKey: "home.settings.pages.gestures",
          groups: [
            {
              id: "gestures",
              titleKey: "home.settings.gesture_controls.gesture_controls_title",
              rows: [
                "enablePlayerGestures",
                "enableHorizontalSwipeSkip",
                "enableLeftSideBrightnessSwipe",
                "enableRightSideVolumeSwipe",
                "enableHoldToSpeed",
                "holdToSpeedRate",
                "enablePinchToZoom",
                "enableDoubleTapToSeek",
              ],
            },
            {
              id: "controls",
              rows: [
                "hideVolumeSlider",
                "hideBrightnessSlider",
                "disableHapticFeedback",
                "safeAreaInControlsEnabled",
              ],
            },
          ],
        },
        {
          id: "quality",
          titleKey: "home.settings.quality.title",
          groups: [
            { id: "default", rows: ["defaultBitrate", "neverTranscodeAtMax"] },
            {
              id: "auto",
              rows: [
                "autoBitrateRatio",
                "autoBitrateTtlMinutes",
                "autoBitrateInNetworkMin",
                "autoBitrateAdapt",
                "last-measure",
                "measure-now",
              ],
            },
            { id: "remote", rows: ["remotePlaybackQuality"] },
            { id: "cast-receiver", rows: ["castReceiverChannel"] },
          ],
        },
        {
          id: "audio-subtitles",
          titleKey: "home.settings.audio_subtitles.title",
          groups: [
            {
              id: "audio",
              titleKey: "home.settings.audio.audio_title",
              rows: [
                "defaultAudioLanguage",
                "playDefaultAudioTrack",
                "rememberAudioSelections",
                "audioTranscodeMode",
              ],
            },
            {
              id: "subtitles",
              titleKey: "home.settings.subtitles.subtitle_title",
              rows: [
                "defaultSubtitleLanguage",
                "subtitleMode",
                "rememberSubtitleSelections",
                "subtitlesOnMute",
                "subtitlesOnMuteAllowRestart",
              ],
            },
            {
              id: "subtitle-style",
              titleKey: "home.settings.subtitles.subtitle_appearance_title",
              descriptionKey:
                "home.settings.subtitles.subtitle_appearance_hint",
              rows: [
                "subtitle-preview",
                "subtitleSize",
                "subtitleMarginY",
                "subtitleAlignX",
                "subtitleAlignY",
                "subtitleFont",
                "subtitleColor",
                "subtitleBackground",
                "subtitleBackgroundOpacity",
                "subtitleBackgroundPadding",
              ],
            },
            {
              id: "opensubtitles",
              titleKey: "home.settings.subtitles.opensubtitles_title",
              descriptionKey: "home.settings.subtitles.opensubtitles_get_key",
              rows: ["openSubtitlesEnabled", "openSubtitlesApiKey"],
            },
          ],
        },
        {
          id: "segment-skip",
          titleKey: "home.settings.pages.segment_skip",
          groups: [
            {
              id: "segments",
              rows: [
                "skipIntro",
                "skipOutro",
                "skipRecap",
                "skipCommercial",
                "skipPreview",
              ],
            },
          ],
        },
        {
          id: "music",
          titleKey: "home.settings.music.title",
          groups: [
            {
              id: "playback",
              titleKey: "home.settings.music.playback_title",
              descriptionKey: "home.settings.music.playback_description",
              rows: ["preferLocalAudio", "musicNormalizationMode"],
            },
            {
              id: "caching",
              titleKey: "home.settings.music.caching_title",
              descriptionKey: "home.settings.music.caching_description",
              rows: [
                "audioLookaheadEnabled",
                "audioLookaheadCount",
                "audioMaxCacheSizeMB",
              ],
            },
          ],
        },
        {
          id: "audiobooks",
          titleKey: "audiobooks.title",
          groups: [
            {
              id: "playback",
              titleKey: "audiobooks.settings.playback_title",
              descriptionKey: "audiobooks.settings.playback_description",
              rows: [
                "audiobookSkipBackSeconds",
                "audiobookSkipForwardSeconds",
                "audiobookPlaybackRate",
                "audiobookAutoRewind",
              ],
            },
            {
              id: "storage",
              titleKey: "audiobooks.settings.storage_title",
              descriptionKey: "audiobooks.settings.storage_description",
              rows: ["audiobookCacheNextPart", "audiobook-downloads"],
            },
          ],
        },
      ],
    },
    {
      id: "personalization",
      titleKey: "home.settings.sections.personalization",
      pages: [
        {
          id: "home",
          titleKey: "home.settings.pages.home",
          groups: [
            {
              id: "carousel",
              rows: [
                "showHeroCarousel",
                "hiddenHomeHeroSections",
                "hiddenHomeHeroMediaTypes",
              ],
            },
            {
              id: "rows",
              rows: [
                "mergeNextUpAndContinueWatching",
                "useEpisodeImagesForNextUp",
                "showUpcomingOnHome",
              ],
            },
            { id: "backdrop", rows: ["showHomeBackdrop"] },
          ],
        },
        {
          id: "interface",
          titleKey: "home.settings.pages.interface",
          groups: [
            {
              id: "language",
              titleKey: "home.settings.languages.title",
              rows: ["preferedLanguage"],
            },
            {
              id: "libraries",
              rows: ["hiddenLibraries", "tabBarLibrary", "hideWatchlistsTab"],
            },
            {
              id: "menus",
              rows: ["showCustomMenuLinks", "hideRemoteSessionButton"],
            },
            {
              id: "tv",
              rows: [
                "tvTypographyScale",
                "showSeriesPosterOnEpisode",
                "tvThemeMusicEnabled",
              ],
            },
          ],
        },
        {
          id: "notifications",
          titleKey: "home.settings.notifications.title",
          groups: [{ id: "server", rows: ["server-notifications"] }],
        },
        {
          id: "downloads",
          titleKey: "home.settings.pages.downloads",
          groups: [{ id: "progress", rows: ["showDownloadLiveActivity"] }],
        },
      ],
    },
    {
      id: "connections",
      titleKey: "home.settings.sections.connections",
      pages: [
        {
          id: "network",
          titleKey: "home.settings.network.title",
          groups: [
            {
              id: "server",
              titleKey: "home.settings.network.current_server",
              rows: ["current-server"],
            },
            { id: "headers", rows: ["custom-headers"] },
            { id: "local", rows: ["local-network"] },
          ],
        },
        {
          id: "integrations",
          titleKey: "home.settings.pages.integrations",
          groups: [
            {
              id: "seerr",
              name: "Seerr",
              rows: [
                "seerrServerUrl",
                "seerrApiKey",
                "autoLoginSeerr",
                "seerr-headers",
              ],
            },
            {
              id: "streamystats",
              name: "Streamystats",
              descriptionKey:
                "home.settings.plugins.streamystats.home_sections_hint",
              rows: [
                "streamyStatsServerUrl",
                "streamyStatsMovieRecommendations",
                "streamyStatsSeriesRecommendations",
                "streamyStatsPromotedWatchlists",
                "streamystats-docs",
                "streamystats-disable",
              ],
            },
            { id: "streamystats-headers", rows: ["streamystats-headers"] },
            {
              id: "search",
              name: "Marlin",
              rows: ["marlinServerUrl", "searchEngine", "marlin-docs"],
            },
            { id: "marlin-headers", rows: ["marlin-headers"] },
            {
              id: "kefintweaks",
              name: "KefinTweaks",
              rows: ["useKefinTweaks"],
            },
            {
              id: "wikidata",
              name: "Wikidata",
              rows: ["wikidataAwardsEnabled"],
            },
            { id: "plugin", rows: ["refresh-plugin-settings"] },
          ],
        },
      ],
    },
    {
      id: "advanced",
      titleKey: "home.settings.sections.advanced",
      pages: [
        {
          id: "video-player",
          titleKey: "home.settings.video_player.title",
          groups: [
            {
              id: "player",
              rows: [
                "videoPlayer",
                "nativeVideoPlayerTV",
                "nativeVideoPlayerAndroidTV",
                "matchRefreshRate",
              ],
            },
            {
              id: "buffer",
              titleKey: "home.settings.buffer.title",
              rows: [
                "mpvCacheEnabled",
                "mpvCacheSeconds",
                "mpvDemuxerMaxBytes",
                "mpvDemuxerMaxBackBytes",
              ],
            },
            {
              id: "output",
              titleKey: "home.settings.vo_driver.title",
              rows: ["mpvVoDriver"],
            },
            {
              id: "decoding",
              titleKey: "home.settings.video_decoding.title",
              rows: ["mpvHwdecMode"],
            },
          ],
        },
        {
          id: "storage",
          titleKey: "home.settings.pages.storage",
          groups: [
            { id: "usage", rows: ["storage-usage", "downloaded-files"] },
            {
              id: "music",
              titleKey: "home.settings.storage.music_cache_title",
              descriptionKey: "home.settings.storage.music_cache_description",
              rows: ["music-cache"],
            },
            { id: "cache", rows: ["image-cache", "clear-cache"] },
          ],
        },
        {
          id: "logs",
          titleKey: "home.settings.pages.logs",
          groups: [{ id: "diagnostics", rows: ["sentryEnabled", "logs"] }],
        },
        {
          id: "about",
          titleKey: "home.settings.pages.about",
          groups: [
            { id: "about", rows: ["app-version"] },
            {
              id: "intro",
              titleKey: "home.settings.intro.title",
              rows: ["intro", "reset-intro"],
            },
          ],
        },
      ],
    },
  ],
  account: {
    id: "account",
    titleKey: "home.settings.switch_user.account",
    groups: [
      {
        id: "user",
        rows: ["user-info", "switch-user", "quick-connect", "pair-tv"],
      },
      {
        id: "security",
        titleKey: "home.settings.security.title",
        rows: ["inactivityTimeout"],
      },
      { id: "session", rows: ["log-out"] },
    ],
  },
};

const ALL_PAGES: readonly LayoutPage[] = [
  ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
  SETTINGS_LAYOUT.account,
];

/** The setting a row sets, or null for a row without one. */
export const settingRowKey = (row: LayoutRow): SettingKey | null =>
  row in SETTINGS_REGISTRY ? (row as SettingKey) : null;

const shownOn = (row: LayoutRow, platform: PlatformFamily): boolean => {
  const key = settingRowKey(row);
  if (key === null) {
    return KEYLESS_ROWS[row as KeylessRowId].platforms[platform] === true;
  }
  const entry: SettingEntry<SettingKey> = SETTINGS_REGISTRY[key];
  return !isInternal(entry) && entry.platforms[platform] === true;
};

/** The rows a page shows on a platform, in order. */
export const rowsOf = (page: PageId, platform: PlatformFamily): LayoutRow[] =>
  (ALL_PAGES.find((candidate) => candidate.id === page)?.groups ?? []).flatMap(
    (group) => group.rows.filter((row) => shownOn(row, platform)),
  );

/** The pages that show something on a platform, the account last. */
export const pagesFor = (platform: PlatformFamily): LayoutPage[] =>
  ALL_PAGES.filter((page) => rowsOf(page.id, platform).length > 0);

/** Every translation key the registry and the layout name. */
export const settingsTextKeys = (): string[] => {
  const keys = new Set<string>();
  const add = (key: string | undefined) => {
    if (key) keys.add(key);
  };
  const addControl = (control: unknown) => {
    if (typeof control !== "object" || control === null) return;
    if ("placeholderKey" in control) add(control.placeholderKey as string);
    if ("options" in control) {
      for (const option of control.options as { labelKey?: string }[]) {
        add(option.labelKey);
      }
    }
  };
  for (const entry of Object.values(
    SETTINGS_REGISTRY,
  ) as SettingEntry<SettingKey>[]) {
    if (isInternal(entry)) continue;
    add(entry.titleKey);
    add(entry.descriptionKey);
    add(entry.searchKey);
    addControl(entry.control);
    for (const variant of Object.values(entry.variants ?? {})) {
      add(variant?.titleKey);
      add(variant?.descriptionKey);
      addControl(variant?.control);
    }
  }
  for (const section of SETTINGS_LAYOUT.sections) add(section.titleKey);
  for (const page of ALL_PAGES) {
    add(page.titleKey);
    for (const group of page.groups) {
      add(group.titleKey);
      add(group.descriptionKey);
    }
  }
  for (const row of Object.values(KEYLESS_ROWS)) {
    add(row.titleKey);
    add(row.descriptionKey);
    add(row.searchKey);
  }
  return [...keys].sort();
};
