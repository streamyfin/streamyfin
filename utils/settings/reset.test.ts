import { stubReactNative } from "@/test-utils/reactNative";
import type { PluginLockableSettings, Settings } from "@/utils/atoms/settings";
import {
  appliedAfterReset,
  pluginRefreshOverlay,
  resolveEffectiveSettings,
} from "@/utils/atoms/settingsOverrides";
import { NO_REMOTE_QUALITY } from "@/utils/cast/remoteQuality";
import { rowsOf, settingRowKey } from "./layout";
import { isInternal, SETTINGS_REGISTRY } from "./registry";
import { isResettable, resetPlan } from "./reset";
import { type RowContext, resolveRow } from "./rowModel";
import type { SettingKey } from "./types";

jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));

// A phone, with the real settings module for its defaults and its reading of the plugin.
stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, readPluginValue } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");

type Served = { locked: boolean; value: unknown };
const locked = (value: unknown): Served => ({ locked: true, value });
const offered = (value: unknown): Served => ({ locked: false, value });

const contextOf = (
  stored: Partial<Record<SettingKey, unknown>>,
  plugin?: Partial<Record<SettingKey, Served>>,
): RowContext => {
  const own = { ...defaultValues, ...stored } as Settings;
  const served = plugin as PluginLockableSettings | undefined;
  return {
    platform: "ios",
    stored: own,
    settings: resolveEffectiveSettings(
      own,
      served,
      defaultValues,
      readPluginValue,
    ),
    plugin: served,
    player: "native",
    engine: "mpv",
    syncPlay: true,
    tvosVersion: null,
    serverVersion: "10.11.5",
    normalize: readPluginValue,
  };
};
const writesOf = (plan: ReturnType<typeof resetPlan>) => ({
  ...plan.app,
  ...plan.profile,
  ...plan.seerr,
});

const KEYS = Object.keys(SETTINGS_REGISTRY) as SettingKey[];
const INTERNAL = KEYS.filter((key) => isInternal(SETTINGS_REGISTRY[key]));
/** What every displayed setting can hold that is not its default. */
const CHANGED = Object.fromEntries(
  KEYS.map((key) => {
    const initial = defaultValues[key];
    if (typeof initial === "boolean") return [key, !initial];
    if (typeof initial === "number") return [key, initial + 1];
    if (key === "remotePlaybackQuality") {
      return [key, { byKind: { cast: "4 Mb/s" }, byTarget: {}, known: [] }];
    }
    return [key, "changed"];
  }),
) as Partial<Record<SettingKey, unknown>>;

describe("what a reset writes", () => {
  it("touches every displayed setting but the crash reports, and no internal one", () => {
    const plan = resetPlan("all", contextOf(CHANGED));

    expect(INTERNAL).toHaveLength(4);
    expect(Object.keys(writesOf(plan)).sort()).toEqual(
      KEYS.filter(
        (key) => !INTERNAL.includes(key) && key !== "sentryEnabled",
      ).sort(),
    );
  });

  it("brings each one back to its reference", () => {
    const context = contextOf(CHANGED);
    const writes = writesOf(resetPlan("all", context));

    for (const key of Object.keys(writes) as SettingKey[]) {
      expect([key, writes[key]]).toEqual([
        key,
        resolveRow(key, context).referenceValue,
      ]);
    }
    expect(writes.forwardSkipTime).toBe(30);
  });

  it("leaves a page's settings alone on the other pages", () => {
    const plan = resetPlan("segment-skip", contextOf(CHANGED));

    expect(Object.keys(writesOf(plan)).sort()).toEqual(
      [...rowsOf("segment-skip", "ios")].sort(),
    );
  });

  // Back on mpv with the page, the cache's rows show again: at their defaults.
  it("resets the rows of the page another setting hides", () => {
    const context = {
      ...contextOf({ videoPlayer: 1, mpvCacheSeconds: 60 }),
      engine: "exoplayer" as const,
    };
    expect(resolveRow("mpvCacheSeconds", context).visible).toBe(false);

    expect(resetPlan("video-player", context).app).toEqual({
      videoPlayer: undefined,
      mpvCacheSeconds: 10,
    });
  });

  // Stored, the server's default would be the user's own from then on, and the
  // admin's next one would not reach the device. A pick that happens to be the
  // server's default holds that next one off just the same.
  it.each(["mpv", "exoplayer"])(
    "empties an Android TV engine picked as %s, which the server's default then fills",
    (picked) => {
      const onTV = (stored: object) => ({
        ...contextOf(stored, { videoEngineAndroidTV: offered("exoplayer") }),
        platform: "androidtv" as const,
      });
      const before = onTV({ videoEngineAndroidTV: picked });
      expect(resolveRow("videoEngineAndroidTV", before).changed).toBe(true);

      const { app } = resetPlan("video-player", before);
      expect(app).toHaveProperty("videoEngineAndroidTV", undefined);

      const after = onTV(app);
      expect(after.settings.videoEngineAndroidTV).toBe("exoplayer");
      expect(resolveRow("videoEngineAndroidTV", after).changed).toBe(false);
    },
  );

  it("writes nothing for what is already at its reference", () => {
    const plan = resetPlan("all", contextOf({}));

    expect(writesOf(plan)).toEqual({});
  });

  it("goes back to the server's default when it gives one", () => {
    const plan = resetPlan(
      "playback",
      contextOf({ forwardSkipTime: 60 }, { forwardSkipTime: offered(45) }),
    );

    expect(plan.app).toEqual({ forwardSkipTime: 45 });
  });

  it("does not move a locked setting", () => {
    const plan = resetPlan(
      "playback",
      contextOf(
        { forwardSkipTime: 60, rewindSkipTime: 60 },
        { forwardSkipTime: locked(45) },
      ),
    );

    expect(plan.app).toEqual({ rewindSkipTime: 10 });
    expect(plan.keys).not.toContain("forwardSkipTime");
  });

  it("empties a secret, even one the server offers", () => {
    const plan = resetPlan(
      "audio-subtitles",
      contextOf(
        { openSubtitlesApiKey: "mine" },
        { openSubtitlesApiKey: offered("theirs") },
      ),
    );

    expect(plan.app).toHaveProperty("openSubtitlesApiKey", undefined);
  });

  // S48: whoever turned the crash reports off stays off, and no reset turns them on.
  it.each([
    ["with no plugin", undefined],
    ["with the server's free default", { sentryEnabled: offered(true) }],
    ["under a lock", { sentryEnabled: locked(true) }],
  ])("keeps the crash reports off %s", (_label, plugin) => {
    const context = contextOf({ sentryEnabled: false }, plugin);

    for (const scope of ["logs", "all"] as const) {
      const plan = resetPlan(scope, context);
      expect(writesOf(plan)).not.toHaveProperty("sentryEnabled");
      expect(plan.keys).not.toContain("sentryEnabled");
    }
    expect(isResettable("sentryEnabled")).toBe(false);
    expect(resolveRow("sentryEnabled", context).changed).toBe(false);
  });
});

describe("the addresses and keys a reset takes away", () => {
  it("are the five typed by hand, and no other setting", () => {
    expect([...resetPlan("all", contextOf(CHANGED)).erased].sort()).toEqual([
      "marlinServerUrl",
      "openSubtitlesApiKey",
      "seerrApiKey",
      "seerrServerUrl",
      "streamyStatsServerUrl",
    ]);
  });

  it("count when the server's own takes their place", () => {
    const plan = resetPlan(
      "integrations",
      contextOf(
        { marlinServerUrl: "https://mine.example" },
        { marlinServerUrl: offered("https://theirs.example") },
      ),
    );

    expect(plan.erased).toEqual(["marlinServerUrl"]);
  });

  it.each([
    [
      "only switches changed",
      { useKefinTweaks: true, autoLoginSeerr: false },
      undefined,
    ],
    [
      "the user emptied the one the server gives",
      { marlinServerUrl: "" },
      { marlinServerUrl: offered("https://theirs.example") },
    ],
    [
      "the administrator locked it",
      { seerrServerUrl: "https://mine.example", seerrApiKey: "mine" },
      {
        seerrServerUrl: locked("https://theirs.example"),
        seerrApiKey: locked("theirs"),
      },
    ],
  ])("are none when %s", (_label, own, plugin) => {
    expect(resetPlan("integrations", contextOf(own, plugin)).erased).toEqual(
      [],
    );
  });
});

describe("the receivers this device met", () => {
  const known = [{ id: "tv", name: "Living room", kind: "cast" as const }];

  it("stay when their qualities are reset", () => {
    const plan = resetPlan(
      "quality",
      contextOf({
        remotePlaybackQuality: {
          byKind: { cast: "4 Mb/s" },
          byTarget: { tv: "8 Mb/s" },
          known,
        },
      }),
    );

    expect(plan.app).toEqual({
      remotePlaybackQuality: { byKind: {}, byTarget: {}, known },
    });
  });

  it("are no change of their own", () => {
    const context = contextOf({
      remotePlaybackQuality: { ...NO_REMOTE_QUALITY, known },
    });

    expect(resolveRow("remotePlaybackQuality", context).changed).toBe(false);
    expect(resetPlan("all", context).app).toEqual({});
  });
});

describe("a setting at its reference in another shape", () => {
  // JSON drops a key without a value, as the Auto quality has.
  it("is not changed once read back from the storage", () => {
    const context = contextOf(JSON.parse(JSON.stringify(defaultValues)));

    expect(
      KEYS.filter((key) => !INTERNAL.includes(key)).filter(
        (key) => resolveRow(key, context).changed,
      ),
    ).toEqual([]);
  });

  it("is not changed when the server describes the language with other fields", () => {
    const context = contextOf(
      {
        defaultSubtitleLanguage: {
          ThreeLetterISOLanguageName: "fre",
          DisplayName: "French",
        },
      },
      {
        defaultSubtitleLanguage: offered({ ThreeLetterISOLanguageName: "fre" }),
      },
    );

    expect(resolveRow("defaultSubtitleLanguage", context).changed).toBe(false);
  });
});

describe("the path of each write", () => {
  const PROFILE = {
    defaultAudioLanguage: { ThreeLetterISOLanguageName: "fre" },
    playDefaultAudioTrack: false,
    rememberAudioSelections: false,
    defaultSubtitleLanguage: { ThreeLetterISOLanguageName: "fre" },
    subtitleMode: "Always",
    rememberSubtitleSelections: false,
  };

  it("sends the six settings of the Jellyfin profile through its writer", () => {
    const plan = resetPlan(
      "audio-subtitles",
      contextOf({ ...PROFILE, subtitleSize: 2 }),
    );

    expect(plan.profile).toEqual({
      defaultAudioLanguage: null,
      playDefaultAudioTrack: true,
      rememberAudioSelections: true,
      defaultSubtitleLanguage: null,
      subtitleMode: "Default",
      rememberSubtitleSelections: true,
    });
    expect(plan.app).toEqual({ subtitleSize: 1 });
  });

  // Clearing the language turns the default track on by itself: said here, the
  // server's own default stands.
  it("says the default track with the audio language", () => {
    const plan = resetPlan(
      "audio-subtitles",
      contextOf(
        {
          defaultAudioLanguage: { ThreeLetterISOLanguageName: "original" },
          playDefaultAudioTrack: false,
        },
        { playDefaultAudioTrack: offered(false) },
      ),
    );

    expect(plan.profile).toEqual({
      defaultAudioLanguage: null,
      playDefaultAudioTrack: false,
    });
  });

  // Jellyfin plays the default track over the original language: its writer turns it off.
  it("settles on the original language when the server gives it", () => {
    const original = { ThreeLetterISOLanguageName: "OriginalLanguage" };
    const plugin = { defaultAudioLanguage: offered(original) };
    const plan = resetPlan(
      "audio-subtitles",
      contextOf(
        { defaultAudioLanguage: { ThreeLetterISOLanguageName: "fre" } },
        plugin,
      ),
    );
    expect(plan.profile).toEqual({
      defaultAudioLanguage: original,
      playDefaultAudioTrack: false,
    });

    const after = contextOf(plan.profile, plugin);
    expect(resetPlan("audio-subtitles", after).profile).toEqual({});
  });

  it("keeps the default track off under a lock on the original language", () => {
    const original = { ThreeLetterISOLanguageName: "OriginalLanguage" };
    const context = contextOf(
      { defaultAudioLanguage: original, playDefaultAudioTrack: false },
      { defaultAudioLanguage: locked(original) },
    );
    expect(resetPlan("audio-subtitles", context).profile).toEqual({});
  });

  it("leaves the audio language under a lock on the default track", () => {
    const plan = resetPlan(
      "audio-subtitles",
      contextOf(PROFILE, { playDefaultAudioTrack: locked(false) }),
    );

    expect(plan.profile).not.toHaveProperty("defaultAudioLanguage");
    expect(plan.profile).not.toHaveProperty("playDefaultAudioTrack");
    expect(plan.profile).toHaveProperty("subtitleMode", "Default");
  });

  // Written before the server answered, they would come back with its profile.
  it("leaves the profile's settings while the server has not answered, and says so", () => {
    const context = contextOf({ ...PROFILE, subtitleSize: 2 });
    const plan = resetPlan("all", context, false);

    expect(plan.profile).toEqual({});
    expect(plan.profileLeft).toBe(true);
    expect(plan.keys).not.toContain("subtitleMode");
    expect(plan.app).toEqual({ subtitleSize: 1 });
    // The copy on the device may not hold the profile yet: it proves nothing.
    expect(resetPlan("all", contextOf({}), false).profileLeft).toBe(true);
    expect(resetPlan("playback", contextOf({}), false).profileLeft).toBe(false);
  });

  it("keeps Seerr's three settings apart, for the way its form clears them", () => {
    const plan = resetPlan(
      "integrations",
      contextOf({
        seerrServerUrl: "https://seerr.example",
        seerrApiKey: "key",
        autoLoginSeerr: false,
        marlinServerUrl: "https://marlin.example",
      }),
    );

    expect(plan.seerr).toEqual({
      seerrServerUrl: undefined,
      seerrApiKey: undefined,
      autoLoginSeerr: true,
    });
    expect(plan.app).toEqual({ marlinServerUrl: "" });
  });
});

// The settings, and the record of the server's defaults already applied to them.
describe("a default the administrator sets after a reset", () => {
  type Plugin = Partial<Record<SettingKey, Served>>;
  const seedLater = (
    stored: Partial<Record<SettingKey, unknown>>,
    recorded: Partial<Record<SettingKey, unknown>>,
    now: Plugin | undefined,
    later: Plugin,
  ) => {
    const plan = resetPlan("playback", contextOf(stored, now));
    const applied = appliedAfterReset(
      plan.keys,
      now as PluginLockableSettings | undefined,
      recorded,
      readPluginValue,
    );
    return {
      applied,
      overlay:
        pluginRefreshOverlay(
          later as PluginLockableSettings,
          applied,
          readPluginValue,
        )?.overlay ?? {},
    };
  };

  it("applies when it is another one", () => {
    const { overlay } = seedLater(
      { forwardSkipTime: 60 },
      { forwardSkipTime: 45 },
      { forwardSkipTime: offered(45) },
      { forwardSkipTime: offered(20) },
    );
    expect(overlay).toEqual({ forwardSkipTime: 20 });
  });

  // Applied once, then taken away: recorded still, it was never applied again.
  it("applies when it is one this device had before", () => {
    const { overlay } = seedLater(
      { forwardSkipTime: 60 },
      { forwardSkipTime: 45 },
      undefined,
      { forwardSkipTime: offered(45) },
    );
    expect(overlay).toEqual({ forwardSkipTime: 45 });
  });

  // The next refresh must not write over what the user picks after the reset.
  it("does not apply again when it has not changed", () => {
    const plugin = { forwardSkipTime: offered(45) };
    const { applied, overlay } = seedLater(
      { forwardSkipTime: 60 },
      {},
      plugin,
      plugin,
    );
    expect(applied).toEqual({ forwardSkipTime: 45 });
    expect(overlay).toEqual({});
  });

  it("keeps the record of the settings the reset left alone", () => {
    const { applied } = seedLater(
      { forwardSkipTime: 60, rewindSkipTime: 60 },
      { forwardSkipTime: 45, skipIntro: "auto" },
      { forwardSkipTime: locked(45) },
      {},
    );
    expect(applied).toEqual({ forwardSkipTime: 45, skipIntro: "auto" });
  });
});

it("offers no reset on the pages without a setting it can bring back", () => {
  const resettable = (page: Parameters<typeof rowsOf>[0]) =>
    rowsOf(page, "ios").some((row) => {
      const key = settingRowKey(row);
      return key !== null && isResettable(key);
    });

  expect(resettable("playback")).toBe(true);
  expect(resettable("network")).toBe(false);
  expect(resettable("logs")).toBe(false);
});
