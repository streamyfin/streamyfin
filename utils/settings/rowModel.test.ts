import { stubReactNative } from "@/test-utils/reactNative";
import en from "@/translations/en.json";
import type { PluginLockableSettings, Settings } from "@/utils/atoms/settings";
import { resolveEffectiveSettings } from "@/utils/atoms/settingsOverrides";
import { NO_REMOTE_QUALITY } from "@/utils/cast/remoteQuality";
import { isInternal, SETTINGS_REGISTRY } from "./registry";
import {
  DISABLED_BY_ADMIN,
  disabledReasonFor,
  platformFamilyOf,
  type RowContext,
  resolveRow,
  tvosVersionOf,
} from "./rowModel";
import {
  type DisplayedEntry,
  PLATFORM_FAMILIES,
  type PlatformFamily,
  type SettingEntry,
  type SettingKey,
} from "./types";

// The real settings module, for its defaults and the plugin's value reading.
// These two reach native code at import and settings.ts only needs them to exist.
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));

// A phone: the defaults below are the iPhone's.
stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, readPluginValue: normalizePluginValue } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");

type Served = { locked: boolean; value: unknown };
const locked = (value: unknown): Served => ({ locked: true, value });
const offered = (value: unknown): Served => ({ locked: false, value });

interface Scene {
  platform?: PlatformFamily;
  stored?: Partial<Record<SettingKey, unknown>>;
  plugin?: Partial<Record<string, Served>>;
  player?: "native" | "classic";
  engine?: "mpv" | "exoplayer";
  syncPlay?: boolean;
  tvosVersion?: number | null;
  serverVersion?: string | null;
}

/** A device as the app sees it, the settings merged by the real precedence rules. */
const contextOf = ({
  platform = "ios",
  stored = {},
  plugin,
  player = "native",
  engine = "mpv",
  syncPlay = true,
  tvosVersion = null,
  serverVersion = "10.11.5",
}: Scene = {}): RowContext => {
  const served = plugin as PluginLockableSettings | undefined;
  const own = { ...defaultValues, ...stored } as Settings;
  return {
    platform,
    stored: own,
    settings: resolveEffectiveSettings(
      own,
      served,
      defaultValues,
      normalizePluginValue,
    ),
    plugin: served,
    player,
    engine,
    syncPlay,
    tvosVersion,
    serverVersion,
    normalize: normalizePluginValue,
  };
};

const rowOf = (key: SettingKey, scene?: Scene) =>
  resolveRow(key, contextOf(scene));

const textOf = (key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      en,
    );

const DISPLAYED = (
  Object.entries(SETTINGS_REGISTRY) as [SettingKey, SettingEntry<SettingKey>][]
).filter(
  (pair): pair is [SettingKey, DisplayedEntry<SettingKey>] =>
    !isInternal(pair[1]),
);

describe("the admin's lock, row by row", () => {
  // The rows of develop's "Other" playback group. Its wrapper greyed the whole
  // group, and dropped its touches, once these three were locked.
  const PLAYBACK_GROUP: SettingKey[] = [
    "defaultVideoOrientation",
    "safeAreaInControlsEnabled",
    "defaultPlaybackSpeed",
    "disableHapticFeedback",
    "showResumeDialog",
    "autoPlayNextEpisode",
    "stillWatchingPreset",
  ];
  const THREE_LOCKS = {
    defaultVideoOrientation: locked(0),
    safeAreaInControlsEnabled: locked(true),
    disableHapticFeedback: locked(false),
  };

  it("greys the three rows the admin locked, not their group", () => {
    const greyed = PLAYBACK_GROUP.filter(
      (key) => rowOf(key, { plugin: THREE_LOCKS, player: "classic" }).disabled,
    );

    expect(greyed).toEqual([
      "defaultVideoOrientation",
      "safeAreaInControlsEnabled",
      "disableHapticFeedback",
    ]);
  });

  // A locked row only greyed itself out: its dropdown still opened, and the
  // value picked there was dropped (#2486, lot L5 of the player work).
  const PICKERS: SettingKey[] = [
    "defaultVideoOrientation",
    "defaultBitrate",
    "defaultPlaybackSpeed",
    "stillWatchingPreset",
  ];

  it.each(PICKERS)("keeps %s closed once locked", (key) => {
    const row = rowOf(key, { plugin: { [key]: locked(defaultValues[key]) } });

    expect(row).toMatchObject({
      locked: true,
      disabled: true,
      canOpen: false,
      disabledReason: DISABLED_BY_ADMIN,
    });
  });

  it.each(PICKERS)("opens %s while the admin leaves it free", (key) => {
    expect(rowOf(key).canOpen).toBe(true);
  });

  it("keeps the still-watching picker closed while autoplay is off", () => {
    const row = rowOf("stillWatchingPreset", {
      stored: { autoPlayNextEpisode: false },
    });

    expect(row).toMatchObject({ locked: false, canOpen: false });
  });

  it("names the admin with the translated sentence", () => {
    expect(DISABLED_BY_ADMIN).toBe("home.settings.disabled_by_admin");
    expect(typeof textOf(DISABLED_BY_ADMIN)).toBe("string");
  });

  // A locked setting stays on screen and in search, greyed: the admin's
  // choice is shown, not taken away.
  it("never hides a row it locks, on any platform", () => {
    const hiddenByLock = DISPLAYED.flatMap(([key]) =>
      PLATFORM_FAMILIES.filter((platform) => {
        const free = rowOf(key, { platform, tvosVersion: 26 });
        const pinned = rowOf(key, {
          platform,
          tvosVersion: 26,
          plugin: { [key]: locked(defaultValues[key]) },
        });
        return free.visible !== pinned.visible;
      }).map((platform) => `${key} on ${platform}`),
    );

    expect(hiddenByLock).toEqual([]);
  });

  it.each([
    ["no plugin at all", undefined],
    ["a plugin that sends nothing", {}],
    ["a plugin that locks another key", { showResumeDialog: locked(true) }],
  ])("takes the app's default and no lock with %s", (_label, plugin) => {
    const row = rowOf("autoPlayNextEpisode", { plugin });

    expect(row).toMatchObject({
      value: defaultValues.autoPlayNextEpisode,
      referenceValue: defaultValues.autoPlayNextEpisode,
      locked: false,
      disabled: false,
      disabledReason: null,
      changed: false,
      canOpen: true,
    });
  });

  // Picking a language can turn playDefaultAudioTrack off (the original
  // language does), which its lock forbids: updateMediaSettings refuses every
  // language then. Develop left that row open and dropped the choice silently.
  it.each(PLATFORM_FAMILIES)(
    "locks the audio language on %s while the default track is locked",
    (platform) => {
      const row = rowOf("defaultAudioLanguage", {
        platform,
        plugin: { playDefaultAudioTrack: locked(true) },
      });

      expect(row).toMatchObject({
        locked: true,
        disabled: true,
        disabledReason: DISABLED_BY_ADMIN,
        canOpen: false,
        changed: false,
      });
    },
  );

  it("leaves the audio language open while the default track is free", () => {
    const row = rowOf("defaultAudioLanguage", {
      plugin: { playDefaultAudioTrack: offered(false) },
    });

    expect(row).toMatchObject({ locked: false, canOpen: true });
  });

  // Each device picks its own player: the setting is not lockable.
  it("reads no lock on the video player", () => {
    const row = rowOf("videoPlayer", { plugin: { videoPlayer: locked(0) } });

    expect(row).toMatchObject({
      locked: false,
      disabled: false,
      canOpen: true,
    });
  });

  it("locks the engine on Android TV", () => {
    const row = rowOf("videoEngineAndroidTV", {
      platform: "androidtv",
      engine: "exoplayer",
      stored: { videoEngineAndroidTV: "mpv" },
      plugin: { videoEngineAndroidTV: locked("exoplayer") },
    });

    expect(row).toMatchObject({
      visible: true,
      locked: true,
      canOpen: false,
      disabledReason: DISABLED_BY_ADMIN,
      appliedValue: "exoplayer",
    });
  });
});

describe("a row that depends on another setting", () => {
  const STREAMYSTATS_OFF = { streamyStatsServerUrl: "" };
  const STREAMYSTATS_ON = { streamyStatsServerUrl: "http://streamystats.test" };
  const reason = (name: string) => `home.settings.disabled_reasons.${name}`;

  it.each<[SettingKey, Scene["stored"], Scene["stored"], string]>([
    [
      "stillWatchingPreset",
      { autoPlayNextEpisode: false },
      { autoPlayNextEpisode: true },
      reason("autoplay_off"),
    ],
    ...(
      [
        "enableHorizontalSwipeSkip",
        "enableLeftSideBrightnessSwipe",
        "enableRightSideVolumeSwipe",
        "enableHoldToSpeed",
        "enablePinchToZoom",
        "enableDoubleTapToSeek",
      ] as const
    ).map((key): [SettingKey, Scene["stored"], Scene["stored"], string] => [
      key,
      { enablePlayerGestures: false },
      { enablePlayerGestures: true },
      reason("player_gestures_off"),
    ]),
    [
      "holdToSpeedRate",
      { enableHoldToSpeed: false },
      { enableHoldToSpeed: true },
      reason("hold_to_speed_off"),
    ],
    [
      "subtitlesOnMuteAllowRestart",
      { subtitlesOnMute: false },
      { subtitlesOnMute: true },
      reason("subtitles_on_mute_off"),
    ],
    [
      "subtitleBackgroundOpacity",
      { subtitleBackground: false },
      { subtitleBackground: true },
      reason("subtitle_background_off"),
    ],
    [
      "subtitleBackgroundPadding",
      { subtitleBackground: false },
      { subtitleBackground: true },
      reason("subtitle_background_off"),
    ],
    [
      "audioLookaheadCount",
      { audioLookaheadEnabled: false },
      { audioLookaheadEnabled: true },
      reason("lookahead_off"),
    ],
    [
      "hideWatchlistsTab",
      STREAMYSTATS_OFF,
      STREAMYSTATS_ON,
      reason("no_streamystats_url"),
    ],
    [
      "streamyStatsMovieRecommendations",
      STREAMYSTATS_OFF,
      STREAMYSTATS_ON,
      reason("no_streamystats_url"),
    ],
    [
      "streamyStatsSeriesRecommendations",
      STREAMYSTATS_OFF,
      STREAMYSTATS_ON,
      reason("no_streamystats_url"),
    ],
    [
      "streamyStatsPromotedWatchlists",
      STREAMYSTATS_OFF,
      STREAMYSTATS_ON,
      reason("no_streamystats_url"),
    ],
  ])(
    "greys %s, with its reason, while what it needs is off",
    (key, off, on, why) => {
      expect(rowOf(key, { stored: off })).toMatchObject({
        visible: true,
        disabled: true,
        locked: false,
        canOpen: false,
        disabledReason: why,
      });
      expect(rowOf(key, { stored: on })).toMatchObject({
        disabled: false,
        disabledReason: null,
        canOpen: true,
      });
    },
  );

  it.each([true, false])(
    "greys the hold speed for the gestures switch, with hold to speed at %s",
    (enableHoldToSpeed) => {
      const row = rowOf("holdToSpeedRate", {
        stored: { enablePlayerGestures: false, enableHoldToSpeed },
      });

      expect(row).toMatchObject({
        disabled: true,
        canOpen: false,
        disabledReason: reason("player_gestures_off"),
      });
    },
  );

  // The registry holds the condition, the model the sentence: a condition
  // added without its sentence would grey a row with no word of why.
  it.each(
    DISPLAYED.filter(([, entry]) => entry.enabledWhen).map(([key]) => key),
  )("has a sentence in en.json for what greys %s", (key) => {
    const { enabledWhen } = SETTINGS_REGISTRY[
      key
    ] as DisplayedEntry<SettingKey>;
    const why = enabledWhen && disabledReasonFor(enabledWhen);

    expect(typeof textOf(why ?? "")).toBe("string");
  });

  it("puts the admin's lock before the condition", () => {
    const row = rowOf("stillWatchingPreset", {
      stored: { autoPlayNextEpisode: false },
      plugin: { stillWatchingPreset: locked("short") },
    });

    expect(row.disabledReason).toBe(DISABLED_BY_ADMIN);
  });

  // The TV's classic player reads neither: it always plays the next episode.
  describe.each<SettingKey>(["autoPlayNextEpisode", "stillWatchingPreset"])(
    "%s",
    (key) => {
      it.each<[PlatformFamily, "native" | "classic", boolean]>([
        ["androidtv", "classic", true],
        ["androidtv", "native", false],
        ["tvos", "classic", true],
        ["tvos", "native", false],
        ["ios", "classic", false],
        ["android", "classic", false],
      ])("on %s with the %s player, waits: %s", (platform, player, waits) => {
        const row = rowOf(key, { platform, player });
        expect(row).toMatchObject({
          visible: true,
          disabled: waits,
          canOpen: !waits,
        });
        expect(row.disabledReason && textOf(row.disabledReason)).toBe(
          waits ? "Only works with the native player." : null,
        );
      });
    },
  );

  it("still waits on auto-play with the TV's native player", () => {
    const row = rowOf("stillWatchingPreset", {
      platform: "tvos",
      stored: { autoPlayNextEpisode: false },
    });
    expect(row.disabledReason).toBe(
      "home.settings.disabled_reasons.autoplay_off",
    );
  });

  it.each([
    [true, true],
    [false, false],
  ])(
    "shows SyncPlay's row when the server offers SyncPlay: %s",
    (syncPlay, visible) => {
      expect(rowOf("syncPlayIgnoreWait", { syncPlay }).visible).toBe(visible);
    },
  );
});

describe("the player section", () => {
  it.each<SettingKey>([
    "mpvCacheEnabled",
    "mpvCacheSeconds",
    "mpvDemuxerMaxBytes",
    "mpvDemuxerMaxBackBytes",
    "mpvVoDriver",
    // ExoPlayer follows the alignment the subtitle file sets.
    "subtitleAlignX",
    "subtitleBackgroundPadding",
  ])("hides %s while ExoPlayer decodes", (key) => {
    expect(rowOf(key, { platform: "androidtv", engine: "mpv" }).visible).toBe(
      true,
    );
    expect(
      rowOf(key, { platform: "androidtv", engine: "exoplayer" }).visible,
    ).toBe(false);
  });

  it.each<[SettingKey, PlatformFamily, "native" | "classic"]>([
    ["safeAreaInControlsEnabled", "ios", "classic"],
    ["enablePinchToZoom", "ios", "native"],
    ["enableDoubleTapToSeek", "android", "native"],
    // Only the native Android TV player reads the content's frame rate.
    ["matchRefreshRate", "androidtv", "native"],
  ])("shows %s on %s with the %s player only", (key, platform, only) => {
    const other = only === "native" ? "classic" : "native";

    expect(rowOf(key, { platform, player: only }).visible).toBe(true);
    expect(rowOf(key, { platform, player: other }).visible).toBe(false);
  });

  it.each([
    [25, true],
    [26, false],
    [27, false],
  ])("on tvOS %s, greys the native Apple TV player: %s", (version, greyed) => {
    const row = rowOf("nativeVideoPlayerTV", {
      platform: "tvos",
      tvosVersion: version,
    });

    expect(row.visible).toBe(true);
    expect(row.disabled).toBe(greyed);
    expect(row.disabledReason).toBe(
      greyed ? "home.settings.disabled_reasons.needs_tvos_26" : null,
    );
  });

  it("names the native Apple TV player without calling it experimental", () => {
    const { titleKey } = rowOf("nativeVideoPlayerTV", { platform: "tvos" });
    expect(textOf(titleKey)).toBe("Native player");
  });

  it.each<["mpv" | "exoplayer", string]>([
    ["mpv", "home.settings.video_player.mpv_note"],
    ["exoplayer", "home.settings.video_player.exoplayer_note"],
  ])("says of the Android TV engine what %s does not do", (engine, note) => {
    const at = { platform: "androidtv", engine } as const;
    expect(rowOf("videoEngineAndroidTV", at).descriptionKey).toBe(note);
  });

  it.each([
    ["12.0.0", true],
    ["10.11.5", false],
    [null, false],
  ])(
    "on a server %s, offers the original audio language: %s",
    (serverVersion, offers) => {
      expect(
        rowOf("defaultAudioLanguage", { serverVersion }).offersOriginalLanguage,
      ).toBe(offers);
      expect(
        rowOf("defaultSubtitleLanguage", { serverVersion })
          .offersOriginalLanguage,
      ).toBe(false);
    },
  );

  it.each<[SettingKey, PlatformFamily, string, unknown[]]>([
    ["videoPlayer", "ios", "home.settings.video_player.title", [2, 0]],
    [
      "videoEngineAndroidTV",
      "androidtv",
      "home.settings.video_player.engine",
      ["mpv", "exoplayer"],
    ],
  ])(
    "offers with %s on %s what it can play",
    (key, platform, title, values) => {
      const row = rowOf(key, { platform });
      const offeredValues =
        row.control.kind === "select" && "options" in row.control
          ? row.control.options.map((option) => option.value)
          : [];

      expect(row.titleKey).toBe(title);
      expect(offeredValues).toEqual(values);
    },
  );

  it.each<[PlatformFamily, boolean, boolean]>([
    ["ios", true, false],
    ["android", true, false],
    ["tvos", false, false],
    ["androidtv", false, true],
  ])(
    "on %s, shows the player's row: %s, the engine's: %s",
    (platform, player, engine) => {
      expect(rowOf("videoPlayer", { platform }).visible).toBe(player);
      expect(rowOf("videoEngineAndroidTV", { platform }).visible).toBe(engine);
    },
  );

  // Unset on purpose, both follow what the platform plays with: the row shows
  // the one in use, as the old picker did, and stores nothing.
  it.each<[string, SettingKey, Scene, unknown, unknown]>([
    [
      "an iPhone that never chose",
      "videoPlayer",
      { player: "native" },
      undefined,
      2,
    ],
    [
      "an Android phone that never chose",
      "videoPlayer",
      { player: "classic" },
      undefined,
      0,
    ],
    [
      "an Android TV that never chose",
      "videoEngineAndroidTV",
      { platform: "androidtv", engine: "mpv" },
      undefined,
      "mpv",
    ],
    [
      "an Android TV on ExoPlayer",
      "videoEngineAndroidTV",
      {
        platform: "androidtv",
        engine: "exoplayer",
        stored: { videoEngineAndroidTV: "exoplayer" },
      },
      "exoplayer",
      "exoplayer",
    ],
  ])("shows what plays on %s", (_label, key, scene, value, applied) => {
    const row = rowOf(key, scene);

    expect(row.value).toBe(value);
    expect(row.appliedValue).toBe(applied);
  });

  // The engine is the device's pick, its address the account's.
  it.each<[string, Partial<Settings>, Settings["searchEngine"]]>([
    ["has no address for it", { searchEngine: "Streamystats" }, "Jellyfin"],
    [
      "has the address of another",
      { searchEngine: "Marlin", streamyStatsServerUrl: "https://s.example" },
      "Jellyfin",
    ],
    [
      "has its address",
      { searchEngine: "Marlin", marlinServerUrl: "https://m.example" },
      "Marlin",
    ],
  ])(
    "shows the engine that answers when the account %s",
    (_, stored, applied) => {
      const row = rowOf("searchEngine", { stored });

      expect(row.value).toBe(stored.searchEngine);
      expect(row.appliedValue).toBe(applied);
    },
  );

  it("shows any other row's value as the one that applies", () => {
    const row = rowOf("forwardSkipTime", { stored: { forwardSkipTime: 15 } });

    expect(row.appliedValue).toBe(15);
  });

  it("hides a row where its platform does not show it", () => {
    expect(rowOf("forwardSkipTime", { platform: "tvos" }).visible).toBe(false);
    expect(rowOf("forwardSkipTime", { platform: "ios" }).visible).toBe(true);
  });
});

describe("the reference a row resets to", () => {
  it.each<[string, SettingKey, Scene, unknown, boolean]>([
    [
      "the app's default, with nothing from the server",
      "forwardSkipTime",
      { stored: { forwardSkipTime: 15 } },
      30,
      true,
    ],
    [
      "the server's free default, once seeded",
      "forwardSkipTime",
      {
        stored: { forwardSkipTime: 15 },
        plugin: { forwardSkipTime: offered(15) },
      },
      15,
      false,
    ],
    [
      "the server's free default, read as the app reads it",
      "subtitleSize",
      { stored: { subtitleSize: 1.2 }, plugin: { subtitleSize: offered(120) } },
      1.2,
      false,
    ],
    [
      "the app's default, when the server's is empty",
      "seerrServerUrl",
      {
        stored: { seerrServerUrl: "" },
        plugin: { seerrServerUrl: offered("") },
      },
      undefined,
      false,
    ],
    [
      "empty for a secret of the user's",
      "seerrApiKey",
      { stored: { seerrApiKey: "my-key" } },
      undefined,
      true,
    ],
    [
      "empty for a secret of the user's over the one the server offers",
      "seerrApiKey",
      {
        stored: { seerrApiKey: "my-key" },
        plugin: { seerrApiKey: offered("served-key") },
      },
      undefined,
      true,
    ],
    // The user's own copy is in storage, and a reset has to clear it.
    [
      "empty for a secret of the user's equal to the one the server offers",
      "seerrApiKey",
      {
        stored: { seerrApiKey: "served-key" },
        plugin: { seerrApiKey: offered("served-key") },
      },
      undefined,
      true,
    ],
    // Never a copy of it to store: the key would stay for the next account.
    // It shows again after a reset, so it is no change to mark.
    [
      "empty for a secret the server offers and the user left alone",
      "seerrApiKey",
      { plugin: { seerrApiKey: offered("served-key") } },
      undefined,
      false,
    ],
    // Crash-report consent changes only by the user's hand or a lock.
    [
      "the app's default for crash reports, which the server never seeds",
      "sentryEnabled",
      { plugin: { sentryEnabled: offered(false) } },
      true,
      false,
    ],
    [
      "the app's own, for the remote quality the plugin only locks",
      "remotePlaybackQuality",
      {
        plugin: {
          remotePlaybackQuality: offered({
            ...NO_REMOTE_QUALITY,
            byKind: { cast: "4 Mb/s" },
          }),
        },
      },
      NO_REMOTE_QUALITY,
      false,
    ],
    // Crash reports are the user's consent: a reset never sets the admin's unlocked choice (S48).
    [
      "the app's own, for the crash reports the plugin only locks",
      "sentryEnabled",
      { plugin: { sentryEnabled: offered(false) } },
      true,
      false,
    ],
  ])("is %s", (_label, key, scene, reference, changed) => {
    const row = rowOf(key, scene);

    expect(row.referenceValue).toEqual(reference);
    expect(row.changed).toBe(changed);
  });

  it("reads an empty text and no text as the same", () => {
    expect(
      rowOf("marlinServerUrl", { stored: { marlinServerUrl: "" } }).changed,
    ).toBe(false);
  });

  // Reset leaves a locked row as it is, so nothing marks it as changed.
  it("marks no locked row as changed", () => {
    const row = rowOf("forwardSkipTime", {
      plugin: { forwardSkipTime: locked(45) },
    });

    expect(row).toMatchObject({ value: 45, locked: true, changed: false });
  });
});

describe("the remote playback quality", () => {
  const ADMIN = { ...NO_REMOTE_QUALITY, byKind: { cast: "1 Mb/s" } };
  const MINE = { ...NO_REMOTE_QUALITY, byKind: { cast: "8 Mb/s" } };

  it("greys its row under a lock the plugin serves, without declaring it", () => {
    const row = rowOf("remotePlaybackQuality", {
      stored: { remotePlaybackQuality: MINE },
      plugin: { remotePlaybackQuality: locked(ADMIN) },
    });

    expect(row).toMatchObject({
      value: ADMIN,
      locked: true,
      canOpen: false,
      disabledReason: DISABLED_BY_ADMIN,
    });
  });

  it("ignores a value the plugin leaves free", () => {
    const row = rowOf("remotePlaybackQuality", {
      stored: { remotePlaybackQuality: MINE },
      plugin: { remotePlaybackQuality: offered(ADMIN) },
    });

    expect(row).toMatchObject({
      value: MINE,
      referenceValue: NO_REMOTE_QUALITY,
      locked: false,
      changed: true,
    });
  });

  // Auto is what a Chromecast plays at with nothing stored.
  it.each([
    ["Auto picked for Chromecast", { byKind: { cast: "Auto" } }, false],
    [
      "Auto picked for one receiver, which no longer follows Chromecast",
      { byTarget: { tv: "Auto" } },
      true,
    ],
  ])("tells whether %s is a change", (_label, own, changed) => {
    const row = rowOf("remotePlaybackQuality", {
      stored: { remotePlaybackQuality: { ...NO_REMOTE_QUALITY, ...own } },
    });

    expect(row.changed).toBe(changed);
  });
});

// A value stored by an older build, or set before a list or a bound changed,
// shows as it is: nothing rewrites it behind the user's back.
it.each<[SettingKey, unknown]>([
  ["forwardSkipTime", 75],
  ["defaultVideoOrientation", 4],
  ["audioTranscodeMode", "7.1"],
])("shows %s stored outside today's choices as it is", (key, stored) => {
  const row = rowOf(key, { stored: { [key]: stored } });

  expect(row.value).toBe(stored);
  expect(row.changed).toBe(true);
});

it("has no row for an internal setting", () => {
  expect(() => rowOf("libraryOptions")).toThrow(/libraryOptions/);
});

describe("the device", () => {
  it.each<[{ OS: string; isTV?: boolean }, PlatformFamily]>([
    [{ OS: "ios", isTV: false }, "ios"],
    [{ OS: "android", isTV: false }, "android"],
    [{ OS: "ios", isTV: true }, "tvos"],
    [{ OS: "android", isTV: true }, "androidtv"],
    [{ OS: "ios" }, "ios"],
  ])("reads %j as %s", (platform, family) => {
    expect(platformFamilyOf(platform)).toBe(family);
  });

  it.each<[{ OS: string; isTV?: boolean; Version: unknown }, number | null]>([
    [{ OS: "ios", isTV: true, Version: "26.1" }, 26],
    [{ OS: "ios", isTV: true, Version: "18.4" }, 18],
    [{ OS: "ios", isTV: false, Version: "26.1" }, null],
    [{ OS: "android", isTV: true, Version: 34 }, null],
    [{ OS: "ios", isTV: true, Version: "" }, null],
  ])("reads the tvOS version of %j as %s", (platform, version) => {
    expect(tvosVersionOf(platform)).toBe(version);
  });
});
