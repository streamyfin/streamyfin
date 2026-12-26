import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { useWatchlistsShown } from "@/hooks/useWatchlistsShown";
import { clearMmkv } from "@/test-utils/mmkv";
import { accountKeyFor } from "@/utils/accountKey";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { storage } from "@/utils/mmkv";
import { SETTINGS_KEY } from "@/utils/storedSettings";
import {
  effectiveSettingsAtom,
  pluginSettingsAccountAtom,
  pluginSettingsAtom,
  recordDefaultsReset,
  type Settings,
  settingsAtom,
  useSettings,
} from "./settings";

/**
 * The addresses of Streamystats and Marlin belong to the account that typed
 * them: Streamystats is sent the Jellyfin token, Marlin what is searched for.
 */

jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);

const store = getDefaultStore();
const STATS = "https://stats.example";
const MARLIN = "https://marlin.example";
const PLUGIN_STATS = "https://stats.of-the-server.example";
const ALICE = { ServerId: "home", Id: "alice" };
const BOB = { ServerId: "home", Id: "bob" };

const signIn = (user: typeof ALICE | null) =>
  act(async () => store.set(userAtom, user as never));
const update = async (values: Partial<Settings>) => {
  const { result } = await renderHook(() => useSettings());
  await act(async () => result.current.updateSettings(values));
};
const inForce = () => store.get(effectiveSettingsAtom);
/** The app started again: everything is read from the disk. */
const restart = async () => {
  await act(async () => store.set(settingsAtom, null));
  await renderHook(() => useSettings());
};
const pluginGives = (locked: boolean, value: string) =>
  act(async () => {
    store.set(pluginSettingsAtom, {
      streamyStatsServerUrl: { locked, value },
    } as never);
    store.set(pluginSettingsAccountAtom, accountKeyFor(store.get(userAtom)));
  });
const refreshWith = async (value: string | undefined) => {
  store.set(apiAtom, {
    getStreamyfinPluginSettings: async () =>
      value ? { streamyStatsServerUrl: { locked: false, value } } : undefined,
  } as never);
  const { result } = await renderHook(() => useSettings());
  await act(async () => {
    await result.current.refreshStreamyfinPluginSettings();
  });
};

beforeEach(async () => {
  clearMmkv();
  store.set(pluginSettingsAtom, undefined);
  store.set(pluginSettingsAccountAtom, null);
  store.set(settingsAtom, null);
  await signIn(ALICE);
  await restart();
});
afterEach(() => {
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

test.each([
  ["streamyStatsServerUrl", STATS],
  ["marlinServerUrl", MARLIN],
] as const)(
  "%s typed by one account is not the next one's",
  async (key, url) => {
    await update({ [key]: url, skipIntro: "none" });
    expect(inForce()[key]).toBe(url);

    await signIn(BOB);
    expect(inForce()[key]).toBe("");
    // The other settings are still the device's.
    expect(inForce().skipIntro).toBe("none");

    await update({ [key]: "https://bob.example" });
    await signIn(ALICE);
    expect(inForce()[key]).toBe(url);
    await signIn(BOB);
    expect(inForce()[key]).toBe("https://bob.example");
  },
);

test("each account finds its own again after a restart", async () => {
  await update({ streamyStatsServerUrl: STATS });
  await signIn(BOB);
  await update({ skipIntro: "none" });
  await restart();
  expect(inForce().streamyStatsServerUrl).toBe("");

  await signIn(ALICE);
  await restart();
  expect(inForce().streamyStatsServerUrl).toBe(STATS);
  expect(storage.getString(SETTINGS_KEY)).not.toContain(STATS);
});

test("one user id on two servers is two accounts", async () => {
  await update({ streamyStatsServerUrl: STATS });
  await signIn({ ...ALICE, ServerId: "work" });
  expect(inForce().streamyStatsServerUrl).toBe("");
});

test("nobody signed in has none, and writes none", async () => {
  await update({ streamyStatsServerUrl: STATS });
  await signIn(null);
  expect(inForce().streamyStatsServerUrl).toBe("");
  await update({ streamyStatsServerUrl: "https://nobody.example" });
  expect(inForce().streamyStatsServerUrl).toBe("");
  await signIn(ALICE);
  expect(inForce().streamyStatsServerUrl).toBe(STATS);
});

test("an address left in the device's settings is nobody's", async () => {
  storage.set(
    SETTINGS_KEY,
    JSON.stringify({ streamyStatsServerUrl: STATS, skipIntro: "none" }),
  );
  await restart();
  expect(inForce().streamyStatsServerUrl).toBe("");
  expect(inForce().skipIntro).toBe("none");
});

test("the engine picked stays for the account that has its address", async () => {
  await update({ marlinServerUrl: MARLIN, searchEngine: "Marlin" });
  await signIn(BOB);
  await update({ skipIntro: "none" });
  expect(inForce().searchEngine).toBe("Marlin");
});

describe("the address the server gives", () => {
  test.each([true, false])("is every account's, locked: %s", async (locked) => {
    await pluginGives(locked, PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(PLUGIN_STATS);
    await signIn(BOB);
    await pluginGives(locked, PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(PLUGIN_STATS);
  });

  test("does not take the place of one typed, unless locked", async () => {
    await update({ streamyStatsServerUrl: STATS });
    await pluginGives(false, PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(STATS);
    await pluginGives(true, PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(PLUGIN_STATS);
  });

  // Seeded once per account: noted for the device, the second account's own
  // address would have been treated otherwise than the first one's.
  test("is applied once to each account, and again when it changes", async () => {
    await refreshWith(PLUGIN_STATS);
    await update({ streamyStatsServerUrl: STATS });
    await refreshWith(PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(STATS);

    await signIn(BOB);
    await update({ streamyStatsServerUrl: "https://bob.example" });
    await refreshWith(PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(PLUGIN_STATS);

    await signIn(ALICE);
    await refreshWith(PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(STATS);
    await refreshWith("https://moved.example");
    expect(inForce().streamyStatsServerUrl).toBe("https://moved.example");
  });

  test("is noted by a reset for the account that asked it", async () => {
    await pluginGives(false, PLUGIN_STATS);
    recordDefaultsReset(
      ["streamyStatsServerUrl"],
      store.get(pluginSettingsAtom),
      "home:alice",
    );
    await update({ streamyStatsServerUrl: STATS });
    await refreshWith(PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(STATS);

    await signIn(BOB);
    await update({ streamyStatsServerUrl: STATS });
    await refreshWith(PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(PLUGIN_STATS);
  });
});

// The plugin's settings outlive a switch of account until the next account's
// arrive, so that a tab they turn on does not go and come back.
describe("the address given to the previous account", () => {
  const CARL = { ServerId: "work", Id: "carl" };
  const WORK_STATS = "https://stats.work.example";

  test("waits for the answer of the next account's, held back until then", async () => {
    await refreshWith(PLUGIN_STATS);
    await signIn(CARL);
    expect(inForce().streamyStatsServerUrl).toBe("");

    await refreshWith(WORK_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(WORK_STATS);
  });

  test("even when both servers give the same settings", async () => {
    await refreshWith(PLUGIN_STATS);
    await signIn(CARL);
    await refreshWith(PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(PLUGIN_STATS);
  });

  test("leaves the next account the one it typed", async () => {
    await signIn(CARL);
    await update({ streamyStatsServerUrl: STATS });
    await signIn(ALICE);
    await refreshWith(PLUGIN_STATS);
    await signIn(CARL);
    expect(inForce().streamyStatsServerUrl).toBe(STATS);
  });

  // The plugin can aim an address at one account of a server alone.
  test("waits for another account of the same server too", async () => {
    await refreshWith(PLUGIN_STATS);
    await signIn(BOB);
    expect(inForce().streamyStatsServerUrl).toBe("");

    await refreshWith(PLUGIN_STATS);
    expect(inForce().streamyStatsServerUrl).toBe(PLUGIN_STATS);
  });

  // Migration 6 says it for the settings an earlier build stored with a session.
  test("waits when nothing says whom it was given to", async () => {
    await pluginGives(true, PLUGIN_STATS);
    await act(async () => store.set(pluginSettingsAccountAtom, null));
    expect(inForce().streamyStatsServerUrl).toBe("");
  });

  // The Watchlists tab going and coming back takes the app down on Apple TV.
  const typed = async () => {
    await refreshWith(undefined);
    await update({ streamyStatsServerUrl: STATS });
  };
  test.each([
    ["the plugin gave it", async () => refreshWith(PLUGIN_STATS), CARL],
    ["the previous account typed it", typed, CARL],
    ["that one was of the same server", typed, BOB],
  ])(
    "keeps its tab in place until that answer when %s",
    async (_, give, next) => {
      await give();
      const seen: boolean[] = [];
      const { result } = await renderHook(() => {
        const shown = useWatchlistsShown();
        seen.push(shown);
        return shown;
      });
      await signIn(next);
      expect(result.current).toBe(true);
      await refreshWith(WORK_STATS);
      expect(result.current).toBe(true);
      expect(seen).not.toContain(false);

      await signIn(ALICE);
      await update({ streamyStatsServerUrl: "" });
      await refreshWith(undefined);
      expect(result.current).toBe(false);
    },
  );
});
