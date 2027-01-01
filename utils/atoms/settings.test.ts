import { act, cleanup, renderHook } from "@testing-library/react-native";
import { AxiosError, type AxiosResponse } from "axios";
import { getDefaultStore } from "jotai";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import { markExpectedError } from "@/utils/errors";
import { logAndCaptureError, writeInfoLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import {
  type PluginSettingsReader,
  RESOLVED_SETTINGS_PATH,
  readPluginSettings,
} from "@/utils/pluginSettingsSource";
import {
  PLUGIN_APPLIED_DEFAULTS_KEY,
  PLUGIN_SETTINGS_KEY,
  SETTINGS_KEY,
} from "@/utils/storedSettings";
import type { PluginLockableSettings } from "./settings";

// The real BITRATES table: which quality is the default, and what the plugin's
// keys resolve to, are under test. Only the dropdown it ships with is native.
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
// The api atoms read expo-device (native at test time);
// settings.ts only reads the atoms.
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));

const mockLogAndCaptureError = jest.mocked(logAndCaptureError);
const mockWriteInfoLog = jest.mocked(writeInfoLog);

// Android TV: the only platform where ExoPlayer ships alongside a
// native-player toggle, so the only place the engine/controls split is
// observable end to end.
stubReactNative({ OS: "android", isTV: true });

// Required after the platform is set, not imported: settings.ts reads
// Platform once, when the module is evaluated.
const {
  defaultValues,
  effectiveSettingsAtom,
  getActivePlayerType,
  getActiveVideoPlayer,
  getActiveVideoPlayerEngine,
  fetchPluginSettings,
  isNativeChromeActive,
  migrateStillWatchingSetting,
  pluginSettingsAccountAtom,
  pluginSettingsAtom,
  readPluginValue,
  recordDefaultsReset,
  redactPluginSettings,
  settingsAtom,
  useSettings,
  VideoPlayer,
} = require("./settings") as typeof import("./settings");
const { resetPlan } =
  require("@/utils/settings/reset") as typeof import("@/utils/settings/reset");
const { apiAtom, userAtom } =
  require("@/utils/atoms/api") as typeof import("@/utils/atoms/api");

/** The failure axios raises once the server has answered with `status`. */
const answeredWith = (status: number) =>
  new AxiosError(
    `Request failed with status code ${status}`,
    AxiosError.ERR_BAD_RESPONSE,
    undefined,
    undefined,
    { status } as AxiosResponse,
  );

/** The failure axios raises when no answer came back at all. */
const neverAnswered = () =>
  new AxiosError("Network Error", AxiosError.ERR_NETWORK);

/** Failures that say nothing about whether the server has the plugin. */
const failuresThatSayNothing: Array<[string, Error]> = [
  ["the request never reaches the server", neverAnswered()],
  ["the server answers with an error of its own", answeredWith(503)],
  ["the answer cannot be read", new TypeError("not the plugin's config")],
  // A portal's page or a proxy's error, refused by the transport.
  [
    "the answer is not the plugin's",
    markExpectedError(new Error("not a settings map")),
  ],
];

describe("engine vs chrome resolution on Android TV", () => {
  test("the engine is honored while the native chrome is on", () => {
    const s = {
      videoPlayer: VideoPlayer.ExoPlayer,
      nativeVideoPlayerAndroidTV: true,
    };
    expect(isNativeChromeActive(s)).toBe(true); // chrome renders
    expect(getActivePlayerType(s)).toBe("exoplayer"); // engine still exo
    expect(getActiveVideoPlayerEngine(s)).toBe(VideoPlayer.ExoPlayer);
  });

  test("exo engine with the chrome off renders the exo JS view", () => {
    const s = {
      videoPlayer: VideoPlayer.ExoPlayer,
      nativeVideoPlayerAndroidTV: false,
    };
    expect(isNativeChromeActive(s)).toBe(false);
    expect(getActiveVideoPlayer(s)).toBe(VideoPlayer.ExoPlayer);
    expect(getActivePlayerType(s)).toBe("exoplayer");
  });

  test("an unset engine pick is ExoPlayer on Android TV", () => {
    expect(isNativeChromeActive({})).toBe(false);
    expect(getActivePlayerType({})).toBe("exoplayer");
    expect(getActiveVideoPlayer({})).toBe(VideoPlayer.ExoPlayer);
    expect(getActiveVideoPlayerEngine(undefined)).toBe(VideoPlayer.ExoPlayer);
  });

  test("an explicit MPV pick keeps MPV, chrome on or off", () => {
    const s = {
      videoPlayer: VideoPlayer.MPV,
      nativeVideoPlayerAndroidTV: true,
    };
    expect(isNativeChromeActive(s)).toBe(true);
    expect(getActivePlayerType(s)).toBe("mpv");
    expect(getActiveVideoPlayerEngine(s)).toBe(VideoPlayer.MPV);
    expect(getActiveVideoPlayer({ videoPlayer: VideoPlayer.MPV })).toBe(
      VideoPlayer.MPV,
    );
  });
});

describe("redactPluginSettings", () => {
  // The app log is read in the app and pasted into bug reports. The plugin
  // sends the Seerr admin key twice while its wire moves, flat under the old
  // name and inside the seerr block, and neither copy may reach the log.
  test("hides the Seerr API key in every shape the plugin sends it", () => {
    const logged = JSON.stringify(
      redactPluginSettings({
        jellyseerrApiKey: { locked: false, value: "flat-key" },
        seerr: { apiKey: { locked: false, value: "block-key" } },
      } as never),
    );

    expect(logged).not.toContain("flat-key");
    expect(logged).not.toContain("block-key");
  });
});

describe("fetchPluginSettings", () => {
  // What it returns goes back to the caller, where signing in at login reads
  // the Seerr address from it, and on to the defaults it seeds: it has to be
  // under the app's names, whatever shape the plugin sent.
  test("hands back the plugin's settings under the app's names", async () => {
    const settings = await fetchPluginSettings({
      getStreamyfinPluginSettings: async () =>
        ({
          jellyseerrServerUrl: {
            locked: true,
            value: "http://seerr.example",
          },
          seerr: { apiKey: { locked: false, value: "a-key" } },
        }) as never,
    });

    expect(settings?.seerrServerUrl).toEqual({
      locked: true,
      value: "http://seerr.example",
    });
    expect(settings?.seerrApiKey).toEqual({ locked: false, value: "a-key" });
    expect(settings && "jellyseerrServerUrl" in settings).toBe(false);
    expect(settings && "seerr" in settings).toBe(false);
  });

  // A server without the plugin serves neither route, which the transport
  // answers with undefined (utils/pluginSettingsSource). That is an answer,
  // and the only one that says anything about the plugin.
  test("gives nothing when the server has no plugin", async () => {
    const settings = await fetchPluginSettings({
      getStreamyfinPluginSettings: async () => undefined,
    });

    expect(settings).toBeUndefined();
  });

  // The refresh runs at every foreground, and against a server without the
  // plugin each one wrote "Got plugin settings" to the app log, with nothing.
  test("logs the settings only when there are some", async () => {
    mockWriteInfoLog.mockClear();

    await fetchPluginSettings({
      getStreamyfinPluginSettings: async () => undefined,
    });
    expect(mockWriteInfoLog).not.toHaveBeenCalled();

    await fetchPluginSettings({
      getStreamyfinPluginSettings: async () =>
        ({ subtitleSize: { locked: true, value: 120 } }) as never,
    });
    expect(mockWriteInfoLog).toHaveBeenCalledWith("Got plugin settings", {
      subtitleSize: { locked: true, value: 120 },
    });
  });

  test.each(failuresThatSayNothing)("fails when %s", async (_case, failure) => {
    await expect(
      fetchPluginSettings({
        getStreamyfinPluginSettings: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
  });
});

describe("the still watching migration", () => {
  test("carries the stored episode cap over to a preset", () => {
    const stored: Record<string, unknown> = {
      maxAutoPlayEpisodeCount: { key: "5", value: 5 },
    };

    expect(migrateStillWatchingSetting(stored)).toBe(true);
    expect(stored).toEqual({ stillWatchingPreset: "long" });
  });

  test("keeps a preset already chosen and drops the old key", () => {
    const stored: Record<string, unknown> = {
      maxAutoPlayEpisodeCount: { key: "Disabled", value: -1 },
      stillWatchingPreset: "short",
    };

    migrateStillWatchingSetting(stored);
    expect(stored).toEqual({ stillWatchingPreset: "short" });
  });

  // Dropping a locked value it cannot read would drop the admin's lock too.
  test("keeps a lock on a plugin cap it cannot read", async () => {
    const settings = await fetchPluginSettings({
      getStreamyfinPluginSettings: async () => ({
        maxAutoPlayEpisodeCount: { locked: true, value: null },
      }),
    } as never);

    expect(settings?.stillWatchingPreset).toEqual({
      locked: true,
      value: "default",
    });
  });

  // A locked empty preset pinned the prompt off, unchangeable.
  test("reads an empty plugin preset as no choice", async () => {
    const fetchWith = (stillWatchingPreset: unknown) =>
      fetchPluginSettings({
        getStreamyfinPluginSettings: async () => ({ stillWatchingPreset }),
      } as never);

    expect(
      (await fetchWith({ locked: true, value: "" }))?.stillWatchingPreset,
    ).toEqual({ locked: true, value: "default" });
    expect(
      (await fetchWith({ locked: false, value: null }))?.stillWatchingPreset,
    ).toBeUndefined();
  });

  test("leaves settings without the old key alone", () => {
    const stored: Record<string, unknown> = { stillWatchingPreset: "long" };

    expect(migrateStillWatchingSetting(stored)).toBe(false);
  });

  test("an empty entry under the new name does not drop the old lock", () => {
    const sent: Record<string, unknown> = {
      maxAutoPlayEpisodeCount: { locked: true, value: 2 },
      stillWatchingPreset: { locked: false, value: null },
    };

    migrateStillWatchingSetting(
      sent,
      (l) => (l as { value?: unknown } | undefined)?.value,
      (preset, l) => ({ ...(l as object), value: preset }),
    );
    expect(sent).toEqual({
      stillWatchingPreset: { locked: true, value: "short" },
    });
  });

  // The admin's lock under the old name outranks a free value under the new.
  test("a locked cap wins over an unlocked preset", () => {
    const sent: Record<string, unknown> = {
      maxAutoPlayEpisodeCount: { locked: true, value: 2 },
      stillWatchingPreset: { locked: false, value: "long" },
    };

    migrateStillWatchingSetting(
      sent,
      (l) => (l as { value?: unknown } | undefined)?.value,
      (preset, l) => ({ ...(l as object), value: preset }),
      () => undefined,
      (l) => (l as { locked?: boolean } | undefined)?.locked === true,
    );
    expect(sent).toEqual({
      stillWatchingPreset: { locked: true, value: "short" },
    });
  });

  // An admin's lock on the new name stands, even with an empty value.
  test("an empty locked preset keeps its lock over a free old cap", async () => {
    const settings = await fetchPluginSettings({
      getStreamyfinPluginSettings: async () => ({
        maxAutoPlayEpisodeCount: { locked: false, value: 5 },
        stillWatchingPreset: { locked: true, value: null },
      }),
    } as never);

    expect(settings?.stillWatchingPreset).toEqual({
      locked: true,
      value: "default",
    });
  });

  // A locked value the app cannot read would otherwise turn the prompt off.
  test("reads a plugin preset it does not know as the nearest one", () => {
    const store = getDefaultStore();
    const effectivePreset = (value: unknown, locked = true) => {
      store.set(pluginSettingsAtom, {
        stillWatchingPreset: { locked, value },
      } as never);
      return store.get(effectiveSettingsAtom).stillWatchingPreset;
    };
    try {
      expect(effectivePreset(5)).toBe("long");
      expect(effectivePreset("medium")).toBe("default");
      // Empty is not an admin's choice: it supplies nothing.
      expect(effectivePreset(null, false)).toBe("default");
    } finally {
      store.set(pluginSettingsAtom, undefined);
    }
  });

  // An admin who pinned the old cap must keep the prompt pinned.
  test("keeps the plugin's lock on the episode cap", async () => {
    const settings = await fetchPluginSettings({
      getStreamyfinPluginSettings: async () => ({
        maxAutoPlayEpisodeCount: { locked: true, value: 2 },
      }),
    } as never);

    expect(settings?.stillWatchingPreset).toEqual({
      locked: true,
      value: "short",
    });
    expect(settings && "maxAutoPlayEpisodeCount" in settings).toBe(false);
  });
});

describe("loading the stored plugin settings", () => {
  // settings.ts reads them while it is imported, through storage.get, which
  // the MMKV augmentation adds. In the app, _layout loads it first; anything
  // that imported settings.ts earlier started the admin's locks empty.
  it("reads them when nothing loaded the MMKV augmentation first", () => {
    const locks = { forwardSkipTime: { locked: true, value: 20 } };
    jest.isolateModules(() => {
      const { storage: fresh } =
        require("@/utils/mmkv") as typeof import("@/utils/mmkv");
      // A plain set: setAny comes from the augmentation this leaves out.
      fresh.set(PLUGIN_SETTINGS_KEY, JSON.stringify(locks));
      const { pluginSettingsAtom: loaded } =
        require("./settings") as typeof import("./settings");
      const { getDefaultStore: freshStore } =
        require("jotai") as typeof import("jotai");
      expect(freshStore().get(loaded)).toEqual(locks);
    });
  });
});

describe("refreshing the plugin settings", () => {
  const stored = {
    showCustomMenuLinks: { locked: true, value: true },
  } as never;
  const store = getDefaultStore();

  const refreshAgainst = async (getStreamyfinPluginSettings: () => unknown) => {
    store.set(apiAtom, { getStreamyfinPluginSettings } as never);
    const { result } = await renderHook(() => useSettings());
    let refreshed: unknown;
    await act(async () => {
      refreshed = await result.current.refreshStreamyfinPluginSettings();
    });
    return refreshed;
  };

  beforeEach(() => {
    mockLogAndCaptureError.mockClear();
    clearMmkv();
    storage.setAny(PLUGIN_SETTINGS_KEY, stored);
    store.set(pluginSettingsAtom, stored);
    store.set(userAtom, { Id: "bob", ServerId: "home" } as never);
    store.set(pluginSettingsAccountAtom, "home:bob");
  });

  // The default store outlives the test: hand it back the way it was found.
  afterEach(async () => {
    await cleanup();
    store.set(apiAtom, null);
    store.set(userAtom, null);
    store.set(pluginSettingsAtom, undefined);
  });

  // The refresh runs every time the app comes to the foreground, which is when
  // a request is most likely to fail: the network is not back yet. Writing
  // "no plugin" over the stored copy dropped every admin lock and hid the tabs
  // the plugin turns on until the next refresh that got through. On Apple TV
  // the tab that reappears takes the app down (Sentry REACT-NATIVE-H).
  test.each(failuresThatSayNothing)(
    "keeps what is stored when %s",
    async (_case, failure) => {
      const refreshed = await refreshAgainst(async () => {
        throw failure;
      });

      expect(refreshed).toBeUndefined();
      expect(store.get(pluginSettingsAtom)).toEqual(stored);
      expect(storage.get(PLUGIN_SETTINGS_KEY)).toEqual(stored);
    },
  );

  // An unreachable server is not the app's fault and is not reported. A
  // failure that is not an HTTP one happened in the app, on an answer that
  // did arrive, and would repeat on every refresh unseen.
  test("reports a failure only when it is not an HTTP one", async () => {
    await refreshAgainst(async () => {
      throw neverAnswered();
    });
    expect(mockLogAndCaptureError).not.toHaveBeenCalled();

    const failure = new TypeError("not the plugin's config");
    await refreshAgainst(async () => {
      throw failure;
    });
    expect(mockLogAndCaptureError).toHaveBeenCalledWith(
      "Refreshing plugin settings failed",
      failure,
    );
  });

  // Something in front of the server can answer in its place with a 200 of
  // its own, a captive portal's login page or a JSON error. That is the
  // user's network, like an unreachable server: what is stored stands, and
  // nothing is reported, on a refresh that runs at every foreground. The last
  // case is the route every published plugin takes: the resolved one missing,
  // and the error in place of the stored configuration.
  test.each([
    ["a login page", "<html><body>Sign in to the Wi-Fi</body></html>", false],
    ["a JSON error", { error: "Sign in" }, false],
    ["a JSON error past a missing resolved route", { error: "Sign in" }, true],
  ])(
    "keeps what is stored and reports nothing when %s answers",
    async (_case, answer, resolvedMissing) => {
      const inFront: PluginSettingsReader = {
        basePath: `https://in-front-${_case.length}.example`,
        pluginGet: async <T>(url: string) => {
          if (resolvedMissing && url === RESOLVED_SETTINGS_PATH) {
            throw Object.assign(new Error("HTTP 404"), {
              response: { status: 404 },
            });
          }
          return { data: answer as T };
        },
      };

      const refreshed = await refreshAgainst(() => readPluginSettings(inFront));

      expect(refreshed).toBeUndefined();
      expect(store.get(pluginSettingsAtom)).toEqual(stored);
      expect(storage.get(PLUGIN_SETTINGS_KEY)).toEqual(stored);
      expect(mockLogAndCaptureError).not.toHaveBeenCalled();
    },
  );

  test("keeps the atom reference only while the plugin settings are unchanged", async () => {
    const before = store.get(pluginSettingsAtom);
    await refreshAgainst(async () => ({
      showCustomMenuLinks: { locked: true, value: true },
    }));
    expect(store.get(pluginSettingsAtom)).toBe(before);

    const changed = { showCustomMenuLinks: { locked: true, value: false } };
    await refreshAgainst(async () => changed);
    expect(store.get(pluginSettingsAtom)).not.toBe(before);
    expect(store.get(pluginSettingsAtom)).toEqual(changed);
  });

  test("forgets what is stored when the server has no plugin", async () => {
    await refreshAgainst(async () => undefined);

    expect(store.get(pluginSettingsAtom)).toBeUndefined();
    expect(storage.get(PLUGIN_SETTINGS_KEY)).toBeUndefined();
  });

  // A sign-in sets the new api and refreshes straight away, through the
  // refresh it took from a render that still had the previous api. Asking
  // with that one sent the previous session's token: none at all on a first
  // sign-in, and on a TV account switch the previous user's, which handed the
  // new user the settings the server resolved for the one before.
  test("asks with the api set last, not the one it was rendered with", async () => {
    const previous = jest.fn(async () => stored);
    const sent = { showCustomMenuLinks: { locked: false, value: false } };
    const current = jest.fn(async () => sent);

    store.set(apiAtom, { getStreamyfinPluginSettings: previous } as never);
    const { result } = await renderHook(() => useSettings());
    const refresh = result.current.refreshStreamyfinPluginSettings;

    let refreshed: unknown;
    await act(async () => {
      store.set(apiAtom, { getStreamyfinPluginSettings: current } as never);
      refreshed = await refresh();
    });

    expect(previous).not.toHaveBeenCalled();
    expect(refreshed).toEqual(sent);
    expect(store.get(pluginSettingsAtom)).toEqual(sent);
  });

  // The answer belongs to the session that asked. One landing after a sign-out
  // or an account switch is the previous user's: written then, it put their
  // settings, an administrator's credentials included, back on the device.
  test("drops an answer that lands after the session moved on", async () => {
    let answer: (value: unknown) => void = () => {};
    const asked = jest.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    store.set(apiAtom, { getStreamyfinPluginSettings: asked } as never);
    const { result } = await renderHook(() => useSettings());

    let refreshed: unknown = "not settled";
    await act(async () => {
      const pending = result.current.refreshStreamyfinPluginSettings();
      store.set(apiAtom, null);
      answer({ showCustomMenuLinks: { locked: false, value: false } });
      refreshed = await pending;
    });

    expect(asked).toHaveBeenCalledTimes(1);
    expect(refreshed).toBeUndefined();
    expect(store.get(pluginSettingsAtom)).toEqual(stored);
    expect(storage.get(PLUGIN_SETTINGS_KEY)).toEqual(stored);
  });

  // Another session's answer is dropped the same way: an account switch
  // replaces the token while the previous account's answer is on its way.
  test("drops an answer that lands after another account signed in", async () => {
    let answer: (value: unknown) => void = () => {};
    const asked = jest.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    store.set(apiAtom, {
      accessToken: "alice",
      getStreamyfinPluginSettings: asked,
    } as never);
    const { result } = await renderHook(() => useSettings());

    let refreshed: unknown = "not settled";
    await act(async () => {
      const pending = result.current.refreshStreamyfinPluginSettings();
      store.set(apiAtom, {
        accessToken: "bob",
        getStreamyfinPluginSettings: asked,
      } as never);
      answer({ showCustomMenuLinks: { locked: false, value: false } });
      refreshed = await pending;
    });

    expect(refreshed).toBeUndefined();
    expect(store.get(pluginSettingsAtom)).toEqual(stored);
  });

  // The same session's api is rebuilt while the answer is on its way: at
  // launch, once the stored session is read back, and when the network changes
  // the server's address. The answer is still that session's, and dropping it
  // left a TV, which is cold started, without its plugin settings.
  test("keeps an answer when the same session's api is rebuilt meanwhile", async () => {
    const sent = { showCustomMenuLinks: { locked: false, value: false } };
    let answer: (value: unknown) => void = () => {};
    const asked = jest.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const launched = {
      accessToken: "alice",
      getStreamyfinPluginSettings: asked,
    };
    store.set(apiAtom, launched as never);
    const { result } = await renderHook(() => useSettings());

    let refreshed: unknown = "not settled";
    await act(async () => {
      const pending = result.current.refreshStreamyfinPluginSettings();
      await Promise.resolve();
      store.set(apiAtom, { ...launched } as never);
      answer(sent);
      refreshed = await pending;
    });

    expect(refreshed).toEqual(sent);
    expect(store.get(pluginSettingsAtom)).toEqual(sent);
  });

  // At an account switch, what is stored is the previous account's. What it
  // signs in with goes at once: its keys, which the API-key sign-in would
  // otherwise use for the next account, and its Seerr address, where a Seerr
  // sign-in starting for the next account would send that account's password.
  // Its locks stay until the new answer replaces them in one write, so a tab
  // they turn on does not disappear and come back meanwhile.
  test("forgets what the previous account signs in with and keeps its locks", async () => {
    const previous = {
      showCustomMenuLinks: { locked: true, value: true },
      streamyStatsServerUrl: { locked: true, value: "https://stats.example" },
      seerrServerUrl: { locked: true, value: "https://seerr.example" },
      seerrApiKey: { locked: true, value: "admin-key" },
      openSubtitlesApiKey: { locked: false, value: "subtitles-key" },
    };
    storage.setAny(PLUGIN_SETTINGS_KEY, previous);
    store.set(pluginSettingsAtom, previous as never);
    const { result } = await renderHook(() => useSettings());

    await act(async () => {
      result.current.forgetPluginSignIns();
    });

    const kept = {
      showCustomMenuLinks: { locked: true, value: true },
      streamyStatsServerUrl: { locked: true, value: "https://stats.example" },
    };
    expect(store.get(pluginSettingsAtom)).toEqual(kept);
    expect(storage.get(PLUGIN_SETTINGS_KEY)).toEqual(kept);
  });

  test("forgets the Seerr key and address in every shape they can be stored under", async () => {
    const previous = {
      showCustomMenuLinks: { locked: true, value: true },
      jellyseerrServerUrl: { locked: true, value: "https://flat.example" },
      jellyseerrApiKey: { locked: true, value: "flat-key" },
      seerr: {
        serverUrl: { locked: true, value: "https://block.example" },
        apiKey: { locked: true, value: "block-key" },
      },
    };
    store.set(pluginSettingsAtom, previous as never);
    const { result } = await renderHook(() => useSettings());

    await act(async () => {
      result.current.forgetPluginSignIns();
    });

    const kept = JSON.stringify(store.get(pluginSettingsAtom));
    for (const value of [
      "https://flat.example",
      "flat-key",
      "https://block.example",
      "block-key",
    ]) {
      expect(kept).not.toContain(value);
    }
  });

  // A refresh at a sign-in that gets no answer has nothing of this account to
  // keep: what is stored is the previous one's, so it goes.
  test.each(failuresThatSayNothing)(
    "leaves nothing of the previous account when the sign-in's refresh fails because %s",
    async (_case, failure) => {
      store.set(pluginSettingsAccountAtom, "home:alice");
      store.set(apiAtom, {
        accessToken: "bob",
        getStreamyfinPluginSettings: async () => {
          throw failure;
        },
      } as never);
      const { result } = await renderHook(() => useSettings());

      await act(async () => {
        await result.current.refreshStreamyfinPluginSettings();
      });

      expect(store.get(pluginSettingsAtom)).toBeUndefined();
      expect(storage.get(PLUGIN_SETTINGS_KEY)).toBeUndefined();
    },
  );

  // Nor does a failure clear anything once the session moved on again: what
  // is stored by then is the next sign-in's business.
  test("leaves the next session's settings alone when a sign-in's refresh fails late", async () => {
    let fail: (error: Error) => void = () => {};
    store.set(pluginSettingsAccountAtom, "home:alice");
    store.set(apiAtom, {
      accessToken: "bob",
      getStreamyfinPluginSettings: () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    } as never);
    const { result } = await renderHook(() => useSettings());

    await act(async () => {
      const pending = result.current.refreshStreamyfinPluginSettings();
      store.set(apiAtom, {
        accessToken: "carol",
        getStreamyfinPluginSettings: async () => undefined,
      } as never);
      fail(new TypeError("too late"));
      await pending;
    });

    expect(store.get(pluginSettingsAtom)).toEqual(stored);
  });

  // The plugin ships its quality unlocked and without a value. Seeded as Max,
  // it wrote Max over Auto on the first refresh of every install.
  test("leaves the default quality on Auto when the plugin's carries no value", async () => {
    store.set(settingsAtom, null);
    try {
      await refreshAgainst(async () => ({
        defaultBitrate: { locked: false },
      }));

      expect(store.get(settingsAtom)?.defaultBitrate).toEqual({
        key: "Auto",
        value: undefined,
      });
    } finally {
      // Unmount first: a null atom under a mounted useSettings reloads it.
      await cleanup();
      store.set(settingsAtom, null);
    }
  });

  test("takes what the server sends", async () => {
    const sent = { showCustomMenuLinks: { locked: false, value: false } };
    const refreshed = await refreshAgainst(async () => sent);

    expect(refreshed).toEqual(sent);
    expect(store.get(pluginSettingsAtom)).toEqual(sent);
    expect(storage.get(PLUGIN_SETTINGS_KEY)).toEqual(sent);
  });

  // The admin's unlocked cap was applied once under its old name. Read under
  // the new one only, it looked unapplied and overwrote the user's choice.
  test("does not seed an episode cap applied under its old name again", async () => {
    store.set(settingsAtom, null);
    storage.set(
      SETTINGS_KEY,
      JSON.stringify({ stillWatchingPreset: "disabled" }),
    );
    storage.setAny(PLUGIN_APPLIED_DEFAULTS_KEY, {
      maxAutoPlayEpisodeCount: { key: "3", value: 3 },
    });

    try {
      await refreshAgainst(async () => ({
        maxAutoPlayEpisodeCount: { locked: false, value: 3 },
      }));

      expect(store.get(settingsAtom)?.stillWatchingPreset).toBe("disabled");
    } finally {
      // Unmount first: a null atom under a mounted useSettings reloads it.
      await cleanup();
      store.set(settingsAtom, null);
    }
  });
});

describe("loading the settings", () => {
  const store = getDefaultStore();

  beforeEach(() => {
    clearMmkv();
    store.set(settingsAtom, null);
  });

  afterEach(() => {
    store.set(settingsAtom, null);
  });

  // An earlier build seeded the plugin's keys into the settings, which belong
  // to the device, and every account signed in after found them there.
  test("drops a key the plugin seeded and keeps one the user typed", async () => {
    storage.set(
      SETTINGS_KEY,
      JSON.stringify({
        seerrApiKey: "admin-key",
        openSubtitlesApiKey: "my-key",
      }),
    );
    storage.setAny(PLUGIN_APPLIED_DEFAULTS_KEY, {
      seerrApiKey: "admin-key",
      openSubtitlesApiKey: "admin-subtitles-key",
    });

    await renderHook(() => useSettings());

    expect(JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}")).toEqual({
      openSubtitlesApiKey: "my-key",
    });
    expect(storage.get(PLUGIN_APPLIED_DEFAULTS_KEY)).toEqual({});
  });

  // Five settings nothing in the app read. Every earlier build wrote their
  // defaults to storage, so they must leave it, and never come back.
  test("drops the five settings nothing reads and keeps the rest", async () => {
    const unread = [
      "downloadQuality",
      "deviceProfile",
      "mediaListCollectionIds",
      "showHomeTitles",
      "usePopularPlugin",
    ];
    const unreadIn = (settings: object) =>
      Object.keys(settings).filter((key) => unread.includes(key));
    const stored = () => JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
    storage.set(
      SETTINGS_KEY,
      JSON.stringify({
        downloadQuality: { label: "Original quality", value: "original" },
        deviceProfile: "Expo",
        mediaListCollectionIds: [],
        showHomeTitles: true,
        usePopularPlugin: true,
        forwardSkipTime: 15,
      }),
    );

    const { result } = await renderHook(() => useSettings());

    expect(unreadIn(result.current.settings)).toEqual([]);
    expect(result.current.settings.forwardSkipTime).toBe(15);
    expect(stored()).toEqual({ forwardSkipTime: 15 });

    await act(async () =>
      result.current.updateSettings({ forwardSkipTime: 20 }),
    );

    expect(stored().forwardSkipTime).toBe(20);
    expect(unreadIn(stored())).toEqual([]);
  });

  // A develop build seeded the plugin's remote quality with its values unchecked: one that is not a key stayed in the
  // settings and threw on the quality page (review of #2580).
  test("keeps only the keys of a stored remote quality", async () => {
    storage.set(
      SETTINGS_KEY,
      JSON.stringify({
        remotePlaybackQuality: {
          byKind: { cast: { key: "8 Mb/s" } },
          byTarget: { "device-a": "4 Mb/s", "device-b": 8 },
          known: [{ id: "device-a", name: "Living room", kind: "cast" }],
        },
      }),
    );

    await renderHook(() => useSettings());

    const expected = {
      byKind: {},
      byTarget: { "device-a": "4 Mbps" },
      known: [{ id: "device-a", name: "Living room", kind: "cast" }],
    };
    expect(store.get(settingsAtom)?.remotePlaybackQuality).toEqual(expected);
    expect(
      JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}").remotePlaybackQuality,
    ).toEqual(expected);
  });
});

// The plugin goes on offering Marlin to the apps that still search through it.
describe("Marlin, sent by the plugin", () => {
  const store = getDefaultStore();

  const signInWith = async (searchEngine: {
    locked: boolean;
    value: string;
  }) => {
    store.set(apiAtom, {
      getStreamyfinPluginSettings: async () => ({
        searchEngine,
        marlinServerUrl: { locked: false, value: "https://marlin.example" },
      }),
    } as never);
    store.set(userAtom, { Id: "bob", ServerId: "home" } as never);
    const { result } = await renderHook(() => useSettings());
    await act(async () => {
      await result.current.refreshStreamyfinPluginSettings();
    });
    return result;
  };

  beforeEach(() => {
    clearMmkv();
    store.set(settingsAtom, null);
  });
  afterEach(async () => {
    await cleanup();
    store.set(settingsAtom, null);
    store.set(pluginSettingsAtom, undefined);
    store.set(pluginSettingsAccountAtom, null);
    store.set(apiAtom, null);
    store.set(userAtom, null);
  });

  test("locked, is a lock on Jellyfin", async () => {
    const result = await signInWith({ locked: true, value: "Marlin" });

    expect(result.current.settings.searchEngine).toBe("Jellyfin");
    expect(result.current.pluginSettings?.searchEngine?.locked).toBe(true);
  });

  test("unlocked, leaves the user's pick, and seeds no address", async () => {
    storage.set(SETTINGS_KEY, JSON.stringify({ searchEngine: "Streamystats" }));
    const result = await signInWith({ locked: false, value: "Marlin" });

    expect(result.current.settings.searchEngine).toBe("Streamystats");
    expect(storage.getString(SETTINGS_KEY)).not.toMatch(/marlin/i);
  });
});

describe("the TV display size", () => {
  const store = getDefaultStore();
  const displaySize = () => store.get(effectiveSettingsAtom).tvTypographyScale;

  beforeEach(() => {
    clearMmkv();
    store.set(settingsAtom, null);
  });

  afterEach(() => {
    store.set(settingsAtom, null);
    store.set(pluginSettingsAtom, undefined);
  });

  // #2984: from a sofa, the text of a first launch was too small to read.
  test("is large on a first launch", async () => {
    await renderHook(() => useSettings());

    expect(displaySize()).toBe("large");
  });

  test.each(["small", "default", "extraLarge"])(
    "stays %s for a viewer who has it",
    async (size) => {
      storage.set(SETTINGS_KEY, JSON.stringify({ tvTypographyScale: size }));
      await renderHook(() => useSettings());

      expect(displaySize()).toBe(size);
    },
  );

  test("is the one the admin locked", async () => {
    await renderHook(() => useSettings());
    await act(async () => {
      store.set(pluginSettingsAtom, {
        tvTypographyScale: { locked: true, value: "default" },
      } as never);
    });

    expect(displaySize()).toBe("default");
  });

  describe("on a server with the plugin", () => {
    type Served = { locked: boolean; value: string };

    /** Signs in, and hands back what the settings page would call. */
    const signIn = async (served: Served) => {
      let sent = served;
      store.set(apiAtom, {
        getStreamyfinPluginSettings: async () => ({ tvTypographyScale: sent }),
      } as never);
      store.set(userAtom, { Id: "bob", ServerId: "home" } as never);
      const { result } = await renderHook(() => useSettings());
      const refresh = () =>
        act(async () => {
          await result.current.refreshStreamyfinPluginSettings();
        });
      await refresh();
      return {
        choose: (tvTypographyScale: string) =>
          act(async () => {
            result.current.updateSettings({ tvTypographyScale } as never);
          }),
        serve: (next: Served) => {
          sent = next;
          return refresh();
        },
        reset: () =>
          act(async () => {
            const { pluginSettings, settings } = result.current;
            const plan = resetPlan("interface", {
              settings,
              stored: store.get(settingsAtom),
              plugin: pluginSettings,
              platform: "androidtv",
              normalize: readPluginValue,
            } as never);
            result.current.updateSettings(plan.app);
            recordDefaultsReset(plan.keys, pluginSettings, "home:bob");
          }),
        refresh,
      };
    };

    afterEach(async () => {
      await cleanup();
      store.set(apiAtom, null);
      store.set(userAtom, null);
      store.set(pluginSettingsAccountAtom, null);
    });

    // The plugin sends its own "default" to every server, chosen or not.
    test("stays large when the plugin sends its own default", async () => {
      await signIn({ locked: false, value: "default" });

      expect(displaySize()).toBe("large");
    });

    test.each(["small", "large", "extraLarge"])(
      "is the %s the admin proposes",
      async (size) => {
        await signIn({ locked: false, value: size });

        expect(displaySize()).toBe(size);
      },
    );

    test("is the default the admin locks, until the lock goes", async () => {
      const { serve } = await signIn({ locked: true, value: "default" });
      expect(displaySize()).toBe("default");

      await serve({ locked: false, value: "default" });
      expect(displaySize()).toBe("large");
    });

    test.each(["small", "default", "extraLarge"])(
      "stays %s for a viewer who has it",
      async (size) => {
        storage.set(SETTINGS_KEY, JSON.stringify({ tvTypographyScale: size }));
        await signIn({ locked: false, value: "default" });

        expect(displaySize()).toBe(size);
      },
    );

    test("goes back to large on a reset, and stays there", async () => {
      const { choose, refresh, reset } = await signIn({
        locked: false,
        value: "default",
      });
      await choose("small");
      expect(displaySize()).toBe("small");

      await reset();
      await refresh();
      expect(displaySize()).toBe("large");
    });
  });
});

describe("the stop playback confirmation", () => {
  test("is off until the user turns it on", () => {
    // Jellyfin's Android TV app, Wholphin, Swiftfin and Plex all leave
    // playback on Back without asking.
    expect(defaultValues.confirmBeforeStoppingPlayback).toBe(false);
  });
});

describe("the Cast receiver channel", () => {
  test("is no choice until the user makes one: the build decides", () => {
    expect(defaultValues.castReceiverChannel).toBeNull();
  });
});

describe("the default quality", () => {
  const store = getDefaultStore();
  const effectiveQuality = () =>
    store.get(effectiveSettingsAtom).defaultBitrate;

  afterEach(() => {
    store.set(pluginSettingsAtom, undefined);
    store.set(settingsAtom, null);
  });

  test("is Auto", () => {
    expect(defaultValues.defaultBitrate).toEqual({
      key: "Auto",
      value: undefined,
    });
  });

  // jellyfin-web's choices, which the settings let the user change.
  test("measures Auto with 70 % of the speed, for an hour, at least 140 Mb/s in the server's network", () => {
    expect(defaultValues.autoBitrateRatio).toBe(0.7);
    expect(defaultValues.autoBitrateTtlMinutes).toBe(60);
    expect(defaultValues.autoBitrateInNetworkMin).toBe(140_000_000);
  });

  test("adapts Auto during playback", () => {
    expect(defaultValues.autoBitrateAdapt).toBe(true);
  });

  // The plugin's own Max: what an admin locked as no cap stays no cap.
  test("is Max when the plugin sends Max as its key", () => {
    store.set(pluginSettingsAtom, {
      defaultBitrate: { locked: true, value: "Max" },
    } as unknown as PluginLockableSettings);

    expect(effectiveQuality()).toEqual({ key: "Max", value: undefined });
  });

  test("is Auto when the plugin sends Auto as its key", () => {
    store.set(pluginSettingsAtom, {
      defaultBitrate: { locked: true, value: "Auto" },
    } as unknown as PluginLockableSettings);

    expect(effectiveQuality()).toEqual({ key: "Auto", value: undefined });
  });

  // Jellyfin leaves a null out of the plugin's JSON, so a default without a
  // value is the one the plugin ships: the app's own, Auto. Read as Max, it
  // kept Auto from ever being the default on a server with the plugin.
  test("is Auto when the plugin locks it without a value", () => {
    store.set(pluginSettingsAtom, {
      defaultBitrate: { locked: true },
    } as unknown as PluginLockableSettings);

    expect(effectiveQuality()).toEqual({ key: "Auto", value: undefined });
  });

  test("is the one the plugin locks, over the user's Auto", () => {
    store.set(settingsAtom, {
      defaultBitrate: { key: "Auto", value: undefined },
    });
    store.set(pluginSettingsAtom, {
      defaultBitrate: { locked: true, value: 8_000_000 },
    } as unknown as PluginLockableSettings);

    expect(effectiveQuality()).toEqual(
      expect.objectContaining({ key: "8 Mbps", value: 8_000_000 }),
    );
  });

  // The plugin still offers the caps of the list before jellyfin-web's.
  test.each([
    [2_000_000, "1.5 Mbps", 1_500_000],
    [250_000, "420 kbps", 420_000],
    ["4 Mb/s", "4 Mbps", 4_000_000],
    [40_000_000, "40 Mbps", 40_000_000],
  ])(
    "is the closest one offered when the plugin locks %s",
    (sent, key, value) => {
      store.set(pluginSettingsAtom, {
        defaultBitrate: { locked: true, value: sent },
      } as unknown as PluginLockableSettings);

      expect(effectiveQuality()).toEqual({ key, value });
    },
  );

  test("is Max when the plugin locks Max over the user's Auto", () => {
    store.set(settingsAtom, {
      defaultBitrate: { key: "Auto", value: undefined },
    });
    store.set(pluginSettingsAtom, {
      defaultBitrate: { locked: true, value: "Max" },
    } as unknown as PluginLockableSettings);

    expect(effectiveQuality()).toEqual({ key: "Max", value: undefined });
  });
});

describe("never transcoding at Max", () => {
  const store = getDefaultStore();
  afterEach(() => {
    store.set(pluginSettingsAtom, undefined);
    store.set(settingsAtom, null);
  });

  test("is off until it is turned on", () => {
    expect(defaultValues.neverTranscodeAtMax).toBe(false);
  });

  test.each([true, false])("is %s when the admin locks it so", (value) => {
    store.set(settingsAtom, { neverTranscodeAtMax: !value });
    store.set(pluginSettingsAtom, {
      neverTranscodeAtMax: { locked: true, value },
    } as unknown as PluginLockableSettings);

    expect(store.get(effectiveSettingsAtom).neverTranscodeAtMax).toBe(value);
  });
});

describe("a setting the admin locked meanwhile", () => {
  const store = getDefaultStore();
  afterEach(() => store.set(pluginSettingsAtom, undefined));

  // A sheet left open keeps the options of the render that built it: a lock
  // that came since must still stop the write, or the choice resurfaces once
  // the admin unlocks it.
  test("is not stored by an update from an earlier render", async () => {
    store.set(pluginSettingsAtom, undefined);
    store.set(settingsAtom, { ...defaultValues, forwardSkipTime: 30 });
    const { result } = await renderHook(() => useSettings());
    const updateFromThatRender = result.current.updateSettings;

    await act(async () => {
      store.set(pluginSettingsAtom, {
        forwardSkipTime: { locked: true, value: 20 },
      } as never);
    });
    await act(async () => updateFromThatRender({ forwardSkipTime: 45 }));

    expect(store.get(settingsAtom)?.forwardSkipTime).toBe(30);
  });
});

describe("a tab bar library the admin picked", () => {
  const store = getDefaultStore();
  afterEach(() => store.set(pluginSettingsAtom, undefined));
  const ID = "f137a2dd21bbc1b99aa5c0f6bf02a805";
  const served = (setting: object) => {
    store.set(pluginSettingsAtom, { tabBarLibrary: setting } as never);
    return store.get(effectiveSettingsAtom).tabBarLibrary;
  };

  test("locked, replaces the user's, or takes the tab away", () => {
    store.set(settingsAtom, { ...defaultValues, tabBarLibrary: { Id: "own" } });
    expect(served({ locked: true, value: ID })).toEqual({ Id: ID });
    // Jellyfin leaves a null out of the plugin's JSON.
    expect(served({ locked: true })).toBeNull();
  });

  test("unlocked, gives way to the user's", () => {
    store.set(settingsAtom, { ...defaultValues, tabBarLibrary: { Id: "own" } });
    expect(served({ locked: false, value: ID })).toEqual({ Id: "own" });
  });

  // "None" and "Remove from tab bar" store null, which reads as nothing set.
  test("unlocked, is suggested once: the user can take the tab away", async () => {
    clearMmkv();
    store.set(settingsAtom, { ...defaultValues });
    store.set(apiAtom, {
      getStreamyfinPluginSettings: async () => ({
        tabBarLibrary: { locked: false, value: ID },
      }),
    } as never);
    const { result } = await renderHook(() => useSettings());
    const refresh = () =>
      act(async () => {
        await result.current.refreshStreamyfinPluginSettings();
      });

    await refresh();
    expect(result.current.settings.tabBarLibrary).toEqual({ Id: ID });

    await act(async () =>
      result.current.updateSettings({ tabBarLibrary: null }),
    );
    expect(result.current.settings.tabBarLibrary).toBeNull();
    await refresh();
    expect(result.current.settings.tabBarLibrary).toBeNull();

    await cleanup();
    store.set(apiAtom, null);
  });
});

describe("a remote quality the admin locked", () => {
  const store = getDefaultStore();
  afterEach(() => store.set(pluginSettingsAtom, undefined));
  const TV = { id: "device-a", name: "Living room", kind: "cast" };

  // The plugin's settings are not type-checked: a locked value missing a part
  // made the receiver's quality read and the settings page throw.
  test("reads a missing part as empty", () => {
    store.set(settingsAtom, { ...defaultValues });
    store.set(pluginSettingsAtom, {
      remotePlaybackQuality: {
        locked: true,
        value: { byKind: { cast: "4 Mb/s" } },
      },
    } as never);

    const quality = store.get(effectiveSettingsAtom).remotePlaybackQuality;

    expect(quality).toEqual({
      byKind: { cast: "4 Mbps" },
      byTarget: {},
      known: [],
    });
    const { bitrateRequestFor } = jest.requireActual(
      "@/utils/cast/remoteQuality",
    ) as typeof import("@/utils/cast/remoteQuality");
    expect(() =>
      bitrateRequestFor({ kind: "cast", id: "device-a" } as never, quality),
    ).not.toThrow();
  });

  // C#/.NET serializes unset plugin subfields as explicit null, which spread
  // overwrote over NO_REMOTE_QUALITY's {} and [] defaults and crashed readers.
  test.each([
    [
      "some subfields",
      { byKind: { cast: "4 Mb/s" }, byTarget: null, known: null },
      { byKind: { cast: "4 Mbps" }, byTarget: {}, known: [] },
    ],
    [
      "all subfields",
      { byKind: null, byTarget: null, known: null },
      { byKind: {}, byTarget: {}, known: [] },
    ],
    [
      "wrong-typed subfields",
      { byKind: ["cast"], byTarget: "4 Mb/s", known: { cast: "4 Mb/s" } },
      { byKind: {}, byTarget: {}, known: [] },
    ],
    // The settings page shows a quality it does not offer by its key: a value
    // that is not a string reached a <Text> as its child and threw.
    [
      "entries of byKind and byTarget",
      {
        byKind: { cast: { key: "8 Mb/s", value: 8_000_000 } },
        byTarget: { "device-a": "4 Mb/s", "device-b": 4_000_000 },
        known: [],
      },
      { byKind: {}, byTarget: { "device-a": "4 Mbps" }, known: [] },
    ],
    // The settings page reads every entry's id and shows its name: one null, or
    // a name React cannot render, hid the whole section.
    [
      "entries of known",
      {
        byKind: {},
        byTarget: {},
        known: [null, "tv", { name: "x" }, { id: "b", name: { x: 1 } }, TV],
      },
      { byKind: {}, byTarget: {}, known: [TV] },
    ],
  ])(
    "normalizes explicit null on %s to empty defaults",
    (_label, value, expected) => {
      store.set(settingsAtom, { ...defaultValues });
      store.set(pluginSettingsAtom, {
        remotePlaybackQuality: {
          locked: true,
          value,
        },
      } as never);

      const quality = store.get(effectiveSettingsAtom).remotePlaybackQuality;

      expect(quality).toEqual(expected);
      const { bitrateRequestFor } = jest.requireActual(
        "@/utils/cast/remoteQuality",
      ) as typeof import("@/utils/cast/remoteQuality");
      expect(() =>
        bitrateRequestFor({ kind: "cast", id: "device-a" } as never, quality),
      ).not.toThrow();
    },
  );
});

describe("a remote quality that is not an object at all", () => {
  const store = getDefaultStore();
  afterEach(() => store.set(pluginSettingsAtom, undefined));

  // The plugin's JSON is not type-checked: an array, a bare string, or null
  // under a locked quality threw on the settings page and the receiver's
  // bitrate read. Locked, it is replaced by no quality at all.
  test.each([
    ["an array", []],
    ["a string", "4 Mb/s"],
    ["null", null],
  ])(
    "locked %s coerces to no quality instead of throwing",
    async (_l, junk) => {
      const migrated = await fetchPluginSettings({
        getStreamyfinPluginSettings: async () =>
          ({ remotePlaybackQuality: { locked: true, value: junk } }) as never,
      });

      const { NO_REMOTE_QUALITY, bitrateRequestFor } = jest.requireActual(
        "@/utils/cast/remoteQuality",
      ) as typeof import("@/utils/cast/remoteQuality");
      expect(migrated?.remotePlaybackQuality).toEqual({
        locked: true,
        value: NO_REMOTE_QUALITY,
      });

      store.set(settingsAtom, { ...defaultValues });
      store.set(pluginSettingsAtom, migrated as never);

      const quality = store.get(effectiveSettingsAtom).remotePlaybackQuality;
      expect(quality).toEqual(NO_REMOTE_QUALITY);
      expect(() =>
        bitrateRequestFor({ kind: "cast", id: "device-a" } as never, quality),
      ).not.toThrow();
    },
  );

  // Unlocked junk is no choice of the admin's at all: dropping the key keeps
  // the receiver qualities the user chose, which the junk would overwrite.
  test.each([
    ["an array", []],
    ["a string", "4 Mb/s"],
    ["null", null],
  ])("unlocked %s leaves the user's own receivers alone", async (_l, junk) => {
    const userQuality = {
      byKind: {},
      byTarget: { "device-a": "8 Mbps" },
      known: [{ id: "device-a", name: "Living room", kind: "cast" as const }],
    };
    const migrated = await fetchPluginSettings({
      getStreamyfinPluginSettings: async () =>
        ({ remotePlaybackQuality: { locked: false, value: junk } }) as never,
    });

    expect(migrated && "remotePlaybackQuality" in migrated).toBe(false);

    store.set(settingsAtom, {
      ...defaultValues,
      remotePlaybackQuality: userQuality,
    });
    store.set(pluginSettingsAtom, migrated as never);

    expect(store.get(effectiveSettingsAtom).remotePlaybackQuality).toEqual(
      userQuality,
    );
  });
});
