import * as SecureStore from "expo-secure-store";
import { Settings } from "react-native";
import { createMMKV } from "react-native-mmkv";
import { MAX_BITRATE_KEY } from "@/constants/Bitrate";
import {
  DURABLE_STORAGE_BACKUP_PREFIX,
  DURABLE_STORAGE_OUTDATED_KEY,
} from "@/constants/DurableStorage";
import { INACTIVITY_LAST_ACTIVITY_STORAGE_KEY } from "@/constants/Inactivity";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { clearNativeSettings } from "@/test-utils/nativeSettings";
import { clearSecureStore, secureStoreValues } from "@/test-utils/secureStore";
import { SETTINGS_BY_ACCOUNT_KEY } from "@/utils/accountSettings";
import { pluginRefreshOverlay } from "@/utils/atoms/settingsOverrides";
import { INTEGRATION_CONFIG_KEY_PREFIX } from "@/utils/customHeaders/integrations";
import { acceptedOriginsKey } from "@/utils/customHeaders/origins";
import * as log from "@/utils/log";
import {
  LATEST_SCHEMA_VERSION,
  runStorageMigrations,
} from "@/utils/migrations";
import {
  PLUGIN_APPLIED_DEFAULTS_KEY,
  PLUGIN_SETTINGS_ACCOUNT_KEY,
  PLUGIN_SETTINGS_KEY,
  SETTINGS_KEY,
} from "@/utils/storedSettings";
import { keepDurableKeysAcrossPurges } from "./durableStorage";

// One launch of the app, in its order: a fresh store over whatever file is
// left on disk, then the migrations.
const launch = () => {
  const storage = createMMKV();
  keepDurableKeysAcrossPurges(storage);
  runStorageMigrations(storage);
  return storage;
};

// tvOS emptying Library/Caches while the app is not running (streamyfin#2390).
const purgeCaches = () => clearMmkv();

// Deleting the app takes its files and UserDefaults, not its Keychain items.
const uninstall = () => {
  clearMmkv();
  clearNativeSettings();
};

const refuseKeychain = () => {
  const refuse = () => {
    throw new Error("Keychain unavailable");
  };
  const calls = [
    jest.spyOn(SecureStore, "getItem").mockImplementation(refuse),
    jest.spyOn(SecureStore, "setItem").mockImplementation(refuse),
  ];
  return () => {
    for (const call of calls) call.mockRestore();
  };
};

beforeEach(() => {
  uninstall();
  clearSecureStore();
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("keepDurableKeysAcrossPurges", () => {
  it("brings back the server, session, saved servers and settings after tvOS purges its caches", () => {
    const written = {
      serverUrl: "http://jellyfin.local:8096",
      token: "abc123",
      user: '{"Id":"u1","Name":"me"}',
      previousServers: '[{"address":"http://jellyfin.local:8096"}]',
      selectedTVServer: '{"address":"http://jellyfin.local:8096"}',
      settings: '{"subtitleSize":80}',
    };
    const first = launch();
    for (const [key, value] of Object.entries(written)) first.set(key, value);

    purgeCaches();
    const next = launch();

    for (const [key, value] of Object.entries(written)) {
      expect([key, next.getString(key)]).toEqual([key, value]);
    }
  });

  it("keeps a session saved by an older build through a purge before its next write", () => {
    createMMKV().set("serverUrl", "http://jellyfin.local:8096");

    launch();
    purgeCaches();

    expect(launch().getString("serverUrl")).toBe("http://jellyfin.local:8096");
  });

  it("does not bring back a signed out session", () => {
    const first = launch();
    first.set("token", "abc123");
    first.remove("token");

    purgeCaches();

    expect(launch().contains("token")).toBe(false);
  });

  it.each([
    ["a plain relaunch", () => {}],
    ["a purge", purgeCaches],
  ])(
    "keeps a session signed out after %s when its copy could not be cleared",
    (_, meanwhile) => {
      const first = launch();
      first.set("token", "abc123");
      const allowKeychain = refuseKeychain();
      first.remove("token");
      allowKeychain();

      meanwhile();

      expect(launch().contains("token")).toBe(false);
      expect([...secureStoreValues.values()]).not.toContain("abc123");
    },
  );

  describe("when the copy of a signed out session could not be cleared", () => {
    const signedInThenRefused = () => {
      const storage = launch();
      storage.set("token", "abc123");
      const allowKeychain = refuseKeychain();
      return { storage, allowKeychain };
    };

    // Settings.set reaches UserDefaults later, on another thread.
    const killBeforeUserDefaults = () => {
      const { storage, allowKeychain } = signedInThenRefused();
      const lost = jest.spyOn(Settings, "set").mockImplementation(() => {});
      storage.remove("token");
      lost.mockRestore();
      return allowKeychain;
    };

    it("stays signed out if the app is killed before UserDefaults has the note", () => {
      const allowKeychain = killBeforeUserDefaults();
      allowKeychain();

      expect(launch().contains("token")).toBe(false);
      expect([...secureStoreValues.values()]).not.toContain("abc123");
    });

    it("stays signed out through a purge after a relaunch the Keychain refused too", () => {
      const allowKeychain = killBeforeUserDefaults();
      launch();
      allowKeychain();

      purgeCaches();

      expect(launch().contains("token")).toBe(false);
    });

    it("stays signed out when the disk has no room for the note", () => {
      const { storage, allowKeychain } = signedInThenRefused();
      const disk = fillDisk();
      storage.remove("token");
      allowKeychain();
      disk.freeSpace();

      expect(launch().contains("token")).toBe(false);
    });

    it("stays signed out when the note in the store is damaged", () => {
      const { storage, allowKeychain } = signedInThenRefused();
      storage.remove("token");
      storage.set(DURABLE_STORAGE_OUTDATED_KEY, "{");
      allowKeychain();

      expect(launch().contains("token")).toBe(false);
    });
  });

  it("does not bring back a value older than the last one written", () => {
    const first = launch();
    first.set("token", "old");
    const allowKeychain = refuseKeychain();
    first.set("token", "new");
    allowKeychain();

    purgeCaches();

    expect(launch().contains("token")).toBe(false);
  });

  it("copies at the next launch a value it could not copy when written", () => {
    const first = launch();
    const allowKeychain = refuseKeychain();
    first.set("token", "abc123");
    allowKeychain();

    launch();
    purgeCaches();

    expect(launch().getString("token")).toBe("abc123");
  });

  it("clears the copy before the value, as the app can be killed in between", () => {
    const storage = createMMKV();
    const remove = storage.remove;
    let copyAtRemoval: string | undefined;
    storage.remove = (key) => {
      copyAtRemoval = secureStoreValues.get(`mmkv_durable_${key}`);
      return remove(key);
    };
    keepDurableKeysAcrossPurges(storage);
    storage.set("token", "abc123");

    storage.remove("token");

    expect(copyAtRemoval).toBe("");
  });

  it("keeps keys the app can rebuild out of the Keychain", () => {
    launch().set("REACT_QUERY_OFFLINE_CACHE", "{}");

    expect([...secureStoreValues.keys()]).not.toContain(
      "mmkv_durable_REACT_QUERY_OFFLINE_CACHE",
    );
  });

  it("still writes to storage when the Keychain refuses the copy", () => {
    const storage = launch();
    jest.spyOn(SecureStore, "setItem").mockImplementation(() => {
      throw new Error("Keychain unavailable");
    });

    storage.set("token", "abc123");

    expect(storage.getString("token")).toBe("abc123");
  });

  it("still launches when the Keychain cannot be read, and restores at the next launch", () => {
    launch().set("token", "abc123");
    purgeCaches();
    const allowKeychain = refuseKeychain();

    expect(() => launch()).not.toThrow();

    allowKeychain();
    expect(launch().getString("token")).toBe("abc123");
  });

  it("works on a store whose methods cannot be assigned, as on Nitro's prototype", () => {
    const methods = createMMKV();
    const prototype = {};
    for (const [name, value] of Object.entries(methods)) {
      Object.defineProperty(prototype, name, { value, writable: false });
    }
    const storage = Object.create(prototype) as typeof methods;

    keepDurableKeysAcrossPurges(storage);
    storage.set("token", "abc123");

    expect(secureStoreValues.get("mmkv_durable_token")).toBe("abc123");
  });

  it("does not run the migrations again over the settings it restored", () => {
    launch().set(
      SETTINGS_KEY,
      JSON.stringify({ defaultBitrate: { key: MAX_BITRATE_KEY } }),
    );

    purgeCaches();

    const settings = JSON.parse(launch().getString(SETTINGS_KEY) ?? "{}");
    expect(settings.defaultBitrate.key).toBe(MAX_BITRATE_KEY);
  });

  it("does not apply a plugin default again over the user's own choice", () => {
    const plugin = { subtitleSize: { locked: false, value: 100 } };
    const first = launch();
    first.set(PLUGIN_APPLIED_DEFAULTS_KEY, '{"subtitleSize":100}');
    first.set(SETTINGS_KEY, '{"subtitleSize":60}');

    purgeCaches();

    const applied = JSON.parse(
      launch().getString(PLUGIN_APPLIED_DEFAULTS_KEY) ?? "{}",
    );
    expect(
      pluginRefreshOverlay(plugin as never, applied, (_, value) => value),
    ).toBeNull();
  });

  // The app's own names for them: the list spells them out.
  it.each([
    SETTINGS_BY_ACCOUNT_KEY,
    PLUGIN_SETTINGS_KEY,
    PLUGIN_SETTINGS_ACCOUNT_KEY,
    ...(["seerr", "streamystats"] as const).flatMap((name) => [
      `${INTEGRATION_CONFIG_KEY_PREFIX}${name}`,
      acceptedOriginsKey(name),
    ]),
    "deviceId",
  ])("keeps %s", (key) => {
    launch().set(key, "{}");

    purgeCaches();

    expect(launch().getString(key)).toBe("{}");
  });

  // Marlin is gone from the app, and its header values are secrets: migration 9
  // finds them through the config, which a purge before the update takes away.
  it.each([
    ["still there", () => {}],
    ["purged", purgeCaches],
  ])("leaves nothing of Marlin's headers, the caches %s", async (_, before) => {
    const config = `${INTEGRATION_CONFIG_KEY_PREFIX}marlin`;
    const origins = "custom_headers_origins_marlin";
    secureStoreValues.set("marlin-secret", "s3cret");
    const older = launch();
    older.set("storageSchemaVersion", 8);
    older.set(
      config,
      JSON.stringify({
        source: "custom",
        customHeaders: [
          {
            key: "X-Gate",
            value: "",
            enabled: true,
            secureValueKey: "marlin-secret",
          },
        ],
      }),
    );
    older.set(origins, '["https://marlin.example"]');
    for (const key of [config, origins]) {
      const value = older.getString(key) as string;
      secureStoreValues.set(`${DURABLE_STORAGE_BACKUP_PREFIX}${key}`, value);
    }
    before();

    const updated = launch();
    await Promise.resolve();

    expect(updated.contains(config)).toBe(false);
    expect(updated.contains(origins)).toBe(false);
    expect([...secureStoreValues].filter(([, value]) => value)).not.toEqual(
      expect.arrayContaining([
        [expect.stringMatching(/marlin/), expect.anything()],
      ]),
    );
  });

  it("counts a session it restored as left alone past any inactivity timeout", () => {
    const first = launch();
    first.set("token", "abc123");
    first.set(INACTIVITY_LAST_ACTIVITY_STORAGE_KEY, Date.now());

    purgeCaches();

    expect(launch().getNumber(INACTIVITY_LAST_ACTIVITY_STORAGE_KEY)).toBe(0);
  });

  it("expires a session before restoring it, as the app can be killed in between", () => {
    launch().set("token", "abc123");
    purgeCaches();
    const storage = createMMKV();
    const set = storage.set;
    let activityAtRestore: number | undefined;
    storage.set = (key, value) => {
      if (key === "token") {
        activityAtRestore = storage.getNumber(
          INACTIVITY_LAST_ACTIVITY_STORAGE_KEY,
        );
      }
      set(key, value);
    };

    keepDurableKeysAcrossPurges(storage);

    expect(storage.getString("token")).toBe("abc123");
    expect(activityAtRestore).toBe(0);
  });

  it("keeps the last activity of a session no purge touched", () => {
    const first = launch();
    first.set("token", "abc123");
    first.set(INACTIVITY_LAST_ACTIVITY_STORAGE_KEY, 1000);

    expect(launch().getNumber(INACTIVITY_LAST_ACTIVITY_STORAGE_KEY)).toBe(1000);
  });

  it("clears the copy of the token too when signing out", () => {
    const first = launch();
    first.set("token", "abc123");

    first.remove("token");

    expect([...secureStoreValues.values()]).not.toContain("abc123");
  });

  it("keeps a sign-in made right after a sign-out", async () => {
    jest
      .spyOn(SecureStore, "deleteItemAsync")
      .mockImplementation(async (key) => {
        await Promise.resolve();
        secureStoreValues.delete(key);
      });
    const first = launch();
    first.set("token", "old");
    first.remove("token");
    first.set("token", "new");
    await new Promise((resolve) => setImmediate(resolve));

    purgeCaches();

    expect(launch().getString("token")).toBe("new");
  });

  describe("on the first launch of an install", () => {
    it("runs no migration", () => {
      const logged = jest.spyOn(log, "writeInfoLog");

      const storage = launch();

      expect(logged).not.toHaveBeenCalled();
      expect(storage.getNumber("storageSchemaVersion")).toBe(
        LATEST_SCHEMA_VERSION,
      );
    });

    it("opens as new after a reinstall, and forgets the earlier install", () => {
      const before = launch();
      before.set("token", "abc123");
      before.set("serverUrl", "http://jellyfin.local:8096");

      uninstall();
      const reinstalled = launch();

      expect(reinstalled.contains("token")).toBe(false);
      expect(reinstalled.contains("serverUrl")).toBe(false);
      expect([...secureStoreValues.values()]).not.toContain("abc123");

      purgeCaches();

      expect(launch().contains("token")).toBe(false);
    });

    it("keeps everything an update finds in the store", () => {
      createMMKV().set("token", "abc123");
      createMMKV().set("storageSchemaVersion", 1);

      expect(launch().getString("token")).toBe("abc123");

      purgeCaches();

      expect(launch().getString("token")).toBe("abc123");
    });

    it("opens as new when a purge came before the update, then keeps what follows", () => {
      const first = launch();
      expect(first.contains("token")).toBe(false);
      first.set("token", "abc123");

      purgeCaches();

      expect(launch().getString("token")).toBe("abc123");
    });

    it("keeps what follows a first launch the Keychain did not answer", () => {
      const allowKeychain = refuseKeychain();
      const first = launch();
      allowKeychain();
      first.set("token", "abc123");
      first.set("serverUrl", "http://jellyfin.local:8096");

      purgeCaches();
      const next = launch();

      expect(next.getString("token")).toBe("abc123");
      expect(next.getString("serverUrl")).toBe("http://jellyfin.local:8096");
    });

    it("does not take an earlier install's copies for its own when they could not be forgotten", () => {
      launch().set("token", "abc123");
      uninstall();
      const allowKeychain = refuseKeychain();
      launch();
      allowKeychain();

      expect(launch().contains("token")).toBe(false);
    });
  });
});
