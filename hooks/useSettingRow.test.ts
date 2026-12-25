import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { createElement, type PropsWithChildren, Suspense, use } from "react";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import type { Settings } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import type { SettingKey } from "@/utils/settings/types";
import { SETTINGS_KEY } from "@/utils/storedSettings";
import type { SettingRowEnv } from "./useSettingRow";

// The real settings module, for its atoms and its writes. These two reach
// native code at import and settings.ts only needs them to exist.
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));

// An iPhone. Required after the platform is set: settings.ts reads it at load.
stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { useSettingRow } =
  require("./useSettingRow") as typeof import("./useSettingRow");

const store = getDefaultStore();
// The page's one Jellyfin profile writer, from useMediaPreferences; what
// crosses it is what the server would be sent.
const updateMediaSettings = jest.fn();
const ENV = { syncPlay: true, serverVersion: "10.11.5", updateMediaSettings };

const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");

const rowFor = <K extends SettingKey>(key: K) =>
  renderHook(() => useSettingRow(key, ENV));

beforeEach(() => {
  clearMmkv();
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
});

// The default store outlives the test: hand it back the way it was found.
afterEach(() => {
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

// The plugin answers after the first readers: the row must follow the lock
// that lands while the settings are on screen.
it("greys its row when the lock arrives while the screen is open", async () => {
  const { result } = await rowFor("autoPlayNextEpisode");
  expect(result.current).toMatchObject({ locked: false, canOpen: true });

  await act(async () =>
    store.set(pluginSettingsAtom, {
      autoPlayNextEpisode: { locked: true, value: false },
    } as never),
  );

  expect(result.current).toMatchObject({
    value: false,
    locked: true,
    disabled: true,
    canOpen: false,
    disabledReason: "home.settings.disabled_by_admin",
  });
});

// A picker opened before the lock landed calls the set of an earlier render.
it.each<[SettingKey, unknown]>([
  ["forwardSkipTime", 45],
  ["subtitleMode", "Always"],
])(
  "writes nothing for %s once locked, even from a picker left open",
  async (key, value) => {
    const { result } = await rowFor(key);
    const staleSet = result.current.set;

    await act(async () =>
      store.set(pluginSettingsAtom, {
        [key]: { locked: true, value: defaultValues[key] },
      } as never),
    );
    await act(async () => staleSet(value as never));

    expect(stored()[key]).toBeUndefined();
    expect(store.get(settingsAtom)?.[key]).toEqual(defaultValues[key]);
    expect(updateMediaSettings).not.toHaveBeenCalled();
  },
);

// The server would refuse it anyway: a language can turn the locked switch off.
it("sends no audio language while the default track is locked", async () => {
  store.set(pluginSettingsAtom, {
    playDefaultAudioTrack: { locked: true, value: true },
  } as never);
  const { result } = await rowFor("defaultAudioLanguage");

  await act(async () =>
    result.current.set({ ThreeLetterISOLanguageName: "fra" } as never),
  );

  expect(updateMediaSettings).not.toHaveBeenCalled();
});

// The page's side of the row moves too: the server stops offering SyncPlay, or
// the profile writer is rebuilt on the locks and queries that have answered.
describe("a set kept from an earlier render", () => {
  const rowUnder = (key: SettingKey, first: SettingRowEnv) =>
    renderHook((env: SettingRowEnv) => useSettingRow(key, env), {
      initialProps: first,
    });

  it("writes nothing once the page has hidden its row", async () => {
    const { result, rerender } = await rowUnder("syncPlayIgnoreWait", ENV);
    const staleSet = result.current.set;

    await rerender({ ...ENV, syncPlay: false });
    await act(async () => staleSet(!defaultValues.syncPlayIgnoreWait as never));

    expect(store.get(settingsAtom)?.syncPlayIgnoreWait).toBe(
      defaultValues.syncPlayIgnoreWait,
    );
  });

  it("writes through the page's current profile writer", async () => {
    const { result, rerender } = await rowUnder("subtitleMode", ENV);
    const staleSet = result.current.set;
    const current = jest.fn();

    await rerender({ ...ENV, updateMediaSettings: current });
    await act(async () => staleSet("Always" as never));

    expect(current).toHaveBeenCalledWith({ subtitleMode: "Always" });
    expect(updateMediaSettings).not.toHaveBeenCalled();
  });

  // The choices load again (another server, a new profile), or have just come.
  it.each([
    ["nothing while the choices load again", false, 0],
    ["once the choices have come", true, 1],
  ])("writes %s", async (_what, loadingFirst, writes) => {
    const waiting: SettingRowEnv = {
      ...ENV,
      loading: new Set<SettingKey>(["subtitleMode"]),
    };
    const [first, then] = loadingFirst ? [waiting, ENV] : [ENV, waiting];
    const { result, rerender } = await rowUnder("subtitleMode", first);
    const staleSet = result.current.set;

    await rerender(then);
    await act(async () => staleSet("Always" as never));

    expect(updateMediaSettings).toHaveBeenCalledTimes(writes);
  });

  // React can run a render and drop it, here because it suspends: the page on
  // screen is still the one before, with its row hidden.
  it("ignores a render that never reached the screen", async () => {
    const pending = new Promise<never>(() => {});
    const { result, rerender } = await renderHook(
      ({ env, suspends }: { env: SettingRowEnv; suspends: boolean }) => {
        const row = useSettingRow("syncPlayIgnoreWait", env);
        if (suspends) use(pending);
        return row;
      },
      {
        initialProps: { env: { ...ENV, syncPlay: false }, suspends: false },
        wrapper: ({ children }: PropsWithChildren) =>
          createElement(Suspense, { fallback: null }, children),
      },
    );
    const shownSet = result.current.set;

    await rerender({ env: ENV, suspends: true });
    await act(async () => shownSet(!defaultValues.syncPlayIgnoreWait));

    expect(store.get(settingsAtom)?.syncPlayIgnoreWait).toBe(
      defaultValues.syncPlayIgnoreWait,
    );
  });
});

it("writes nothing while what the row needs is off", async () => {
  store.set(settingsAtom, { ...defaultValues, autoPlayNextEpisode: false });
  const { result } = await rowFor("stillWatchingPreset");

  await act(async () => result.current.set("short"));

  expect(store.get(settingsAtom)?.stillWatchingPreset).toBe(
    defaultValues.stillWatchingPreset,
  );
});

// The six settings that mirror the Jellyfin profile go to the server with it.
it.each<[SettingKey, unknown]>([
  ["subtitleMode", "Always"],
  ["playDefaultAudioTrack", false],
  ["rememberAudioSelections", false],
  ["rememberSubtitleSelections", false],
  ["defaultAudioLanguage", { ThreeLetterISOLanguageName: "fra" }],
  ["defaultSubtitleLanguage", { ThreeLetterISOLanguageName: "fra" }],
])("writes %s through the Jellyfin profile", async (key, value) => {
  const { result } = await rowFor(key);

  await act(async () => result.current.set(value as never));

  expect(updateMediaSettings).toHaveBeenCalledWith({ [key]: value });
  expect(stored()[key]).toBeUndefined();
});

it("writes any other setting to the app's own settings", async () => {
  const { result } = await rowFor("forwardSkipTime");

  await act(async () => result.current.set(45));

  expect(stored().forwardSkipTime).toBe(45);
  expect(result.current).toMatchObject({ value: 45, changed: true });
  expect(updateMediaSettings).not.toHaveBeenCalled();
});

// Only a key the user stored is theirs to reset, the server's own one included:
// left in storage, it would stay for the next account on the device.
describe("a secret the server offers unlocked", () => {
  const rowWith = (seerrApiKey: string | undefined) => {
    store.set(settingsAtom, { ...defaultValues, seerrApiKey });
    store.set(pluginSettingsAtom, {
      seerrApiKey: { locked: false, value: "served-key" },
    } as never);
    return rowFor("seerrApiKey");
  };

  it.each([
    ["left alone", undefined, "served-key", false],
    ["typed the same", "served-key", "served-key", true],
    ["typed another", "my-key", "my-key", true],
  ])("%s, reads as it should", async (_label, own, value, changed) => {
    const { result } = await rowWith(own);

    expect(result.current).toMatchObject({ value, changed });
  });

  it.each(["served-key", "my-key"])(
    "leaves nothing of %s in storage after a reset, and no change to mark",
    async (own) => {
      const { result } = await rowWith(own);

      await act(async () => result.current.set(result.current.referenceValue));

      expect(storage.getString(SETTINGS_KEY)).not.toMatch(/-key"/);
      expect(store.get(settingsAtom)?.seerrApiKey).toBeUndefined();
      expect(result.current).toMatchObject({
        value: "served-key",
        changed: false,
      });
    },
  );
});

// A value an older build stored, outside today's bounds or choices, shows as
// it is and is not written back over when the row mounts.
it("shows a stored value outside today's choices without rewriting it", async () => {
  const saved = JSON.stringify({
    ...defaultValues,
    forwardSkipTime: 75,
    defaultVideoOrientation: 4,
  });
  storage.set(SETTINGS_KEY, saved);
  store.set(settingsAtom, null);

  const skip = await rowFor("forwardSkipTime");
  const orientation = await rowFor("defaultVideoOrientation");

  expect(skip.result.current.value).toBe(75);
  expect(orientation.result.current.value).toBe(4);
  expect(storage.getString(SETTINGS_KEY)).toBe(saved);
});

// What renders follows the settings: picking the classic player hides the
// native player's gestures and shows the classic one's safe area switch.
it("follows the player the settings pick", async () => {
  const pinch = await rowFor("enablePinchToZoom");
  const safeArea = await rowFor("safeAreaInControlsEnabled");
  expect(pinch.result.current.visible).toBe(true);
  expect(safeArea.result.current.visible).toBe(false);

  await act(async () =>
    store.set(settingsAtom, { ...defaultValues, videoPlayer: 0 }),
  );

  expect(pinch.result.current.visible).toBe(false);
  expect(safeArea.result.current.visible).toBe(true);
});

it("reads the server and SyncPlay from the page", async () => {
  const { result } = await renderHook(() =>
    useSettingRow("defaultAudioLanguage", { ...ENV, serverVersion: "12.0.0" }),
  );
  const syncPlay = await renderHook(() =>
    useSettingRow("syncPlayIgnoreWait", { ...ENV, syncPlay: false }),
  );

  expect(result.current.offersOriginalLanguage).toBe(true);
  expect(syncPlay.result.current.visible).toBe(false);
});
