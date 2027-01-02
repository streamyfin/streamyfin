// The log module reaches Sentry and MMKV, so it is stubbed with the surface
// this spec's module under test actually calls.
const errors: string[] = [];
jest.mock("@/utils/log", () => ({
  writeToLog: () => undefined,
  logAndCaptureError: () => undefined,
  writeInfoLog: () => undefined,
  writeErrorLog: (message: string) => void errors.push(message),
  writeDebugLog: () => undefined,
  readFromLog: () => [],
}));

// Importing the module pulls in @/utils/mmkv, which lands on the in-memory
// double — the tests below drive an injected store, not this one.
import { secureStoreValues } from "@/test-utils/secureStore";
import { LATEST_SCHEMA_VERSION, runStorageMigrations } from "./migrations";

jest.mock(
  "expo-secure-store",
  () => jest.requireActual("@/test-utils/secureStore").secureStoreModule,
);

const data = new Map<string, boolean | number | string>();
const store = {
  getNumber: (key: string) => data.get(key) as number | undefined,
  getString: (key: string) => data.get(key) as string | undefined,
  getAllKeys: () => [...data.keys()],
  set: (key: string, value: boolean | number | string) =>
    void data.set(key, value),
  remove: (key: string) => void data.delete(key),
};

const version = () => data.get("storageSchemaVersion");

beforeEach(() => {
  data.clear();
  errors.length = 0;
});

describe("runStorageMigrations", () => {
  test("stamps a fresh install without running migrations", () => {
    runStorageMigrations(store);

    expect(version()).toBe(LATEST_SCHEMA_VERSION);
    expect([...data.keys()]).toEqual(["storageSchemaVersion"]);
  });

  test("clears hasShownIntro for an existing install", () => {
    data.set("token", "abc");
    data.set("hasShownIntro", true);

    runStorageMigrations(store);

    expect(data.has("hasShownIntro")).toBe(false);
    expect(data.get("token")).toBe("abc");
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  test("logs a migration that throws and leaves it pending", () => {
    data.set("token", "abc");
    const failing = {
      ...store,
      remove: () => {
        throw new Error("remove failed");
      },
    };

    runStorageMigrations(failing);

    expect(errors[0]).toBe("Storage migration 1 failed");
    expect(version()).toBeUndefined();

    // It retries on the next launch, against a store that works again.
    runStorageMigrations(store);

    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  test("redacts credentials the app log stored before redaction existed", () => {
    const token = "0123456789abcdef0123456789abcdef";
    data.set("storageSchemaVersion", 1);
    data.set(
      "logs",
      JSON.stringify([
        {
          timestamp: "2026-09-27T15:04:07.000Z",
          level: "INFO",
          message: `[native player] getSubtitleTracks: found sub track id=2, title=Stream.subrip?ApiKey=${token}, lang=none, external=true`,
        },
      ]),
    );

    runStorageMigrations(store);

    const stored = data.get("logs") as string;
    expect(stored).not.toContain(token);
    expect(JSON.parse(stored)[0].message).toContain(
      "title=Stream.subrip?ApiKey=[redacted]",
    );
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  test("drops an app log it cannot read", () => {
    data.set("storageSchemaVersion", 1);
    data.set("logs", '[{"message":"?api_key=0123456789abcdef');

    runStorageMigrations(store);

    expect(data.has("logs")).toBe(false);
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  // The redaction reached develop after the Seerr move took 3: an install
  // already stamped at 3 must still run it, which it would not as a 2.
  test("redacts the app log on an install already stamped at 3", () => {
    const token = "0123456789abcdef0123456789abcdef";
    data.set("storageSchemaVersion", 3);
    data.set(
      "logs",
      JSON.stringify([
        {
          timestamp: "2026-09-27T15:04:07.000Z",
          level: "INFO",
          message: `[native player] getSubtitleTracks: found sub track id=2, title=Stream.subrip?ApiKey=${token}, lang=none, external=true`,
        },
      ]),
    );

    runStorageMigrations(store);

    expect(data.get("logs")).not.toContain(token);
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  test("takes out the header value a refused request left in the app log", () => {
    data.set("storageSchemaVersion", 6);
    data.set(
      "logs",
      JSON.stringify([
        {
          timestamp: "2026-12-29T12:00:00.000Z",
          level: "WARN",
          message:
            "Server check: failed — Error: fetch failed: java.lang.IllegalArgumentException: Unexpected char 0xe9 at 10 in X-Gateway value: invented-sécret",
        },
      ]),
    );

    runStorageMigrations(store);

    expect(data.get("logs")).not.toContain("sécret");
    expect(data.get("logs")).toContain("in X-Gateway value: [redacted]");
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  test("does not re-run once the store is up to date", () => {
    data.set("storageSchemaVersion", LATEST_SCHEMA_VERSION);
    data.set("hasShownIntro", true);

    runStorageMigrations(store);

    // The intro was dismissed after migrating, so it must stay dismissed.
    expect(data.get("hasShownIntro")).toBe(true);
  });
});

describe("the Seerr session", () => {
  // An install from before the rename, already past migration 1.
  beforeEach(() => {
    data.set("storageSchemaVersion", 1);
  });

  test("moves to the names it has now", () => {
    data.set("JELLYSEERR_USER", '{"id":7}');
    data.set("JELLYSEERR_COOKIES", '["connect.sid=s%3A1"]');

    runStorageMigrations(store);

    expect(data.get("SEERR_USER")).toBe('{"id":7}');
    expect(data.get("SEERR_COOKIES")).toBe('["connect.sid=s%3A1"]');
    expect(data.has("JELLYSEERR_USER")).toBe(false);
    expect(data.has("JELLYSEERR_COOKIES")).toBe(false);
  });

  // A device that already signed in under the new names keeps that session:
  // the old one is older by construction.
  test("keeps a session already under the new names", () => {
    data.set("SEERR_USER", '{"id":9}');
    data.set("JELLYSEERR_USER", '{"id":7}');

    runStorageMigrations(store);

    expect(data.get("SEERR_USER")).toBe('{"id":9}');
    expect(data.has("JELLYSEERR_USER")).toBe(false);
  });
});

describe("the default quality", () => {
  const settings = (stored: Record<string, unknown>) =>
    data.set("settings", JSON.stringify(stored));
  const storedQuality = () =>
    JSON.parse(data.get("settings") as string).defaultBitrate;

  // An install from before Auto, past every migration that came before it.
  beforeEach(() => {
    data.set("storageSchemaVersion", 4);
  });

  // Max was the default, and saving any setting stored the defaults with it:
  // a Max on the device cannot be told from one nobody picked.
  test("moves from Max, the old default, to Auto", () => {
    settings({ defaultBitrate: { key: "Max" }, forwardSkipTime: 15 });

    runStorageMigrations(store);

    expect(storedQuality()).toEqual({ key: "Auto" });
    expect(JSON.parse(data.get("settings") as string).forwardSkipTime).toBe(15);
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  test("moves once: Max picked again afterwards stays Max", () => {
    settings({ defaultBitrate: { key: "Max" } });
    runStorageMigrations(store);

    settings({ defaultBitrate: { key: "Max" } });
    runStorageMigrations(store);

    expect(storedQuality()).toEqual({ key: "Max" });
  });

  test("keeps a fixed quality", () => {
    settings({ defaultBitrate: { key: "8 Mb/s", value: 8_000_000 } });

    runStorageMigrations(store);

    expect(storedQuality()).toEqual({ key: "8 Mbps", value: 8_000_000 });
  });

  // The plugin's Max is a default without a value, which the app now reads as
  // its own default, Auto: the Max it seeded moves with the others.
  test("moves a Max the server's plugin set to Auto too", () => {
    settings({ defaultBitrate: { key: "Max" } });
    data.set(
      "STREAMYFIN_PLUGIN_APPLIED_DEFAULTS",
      JSON.stringify({ defaultBitrate: { key: "Max" } }),
    );

    runStorageMigrations(store);

    expect(storedQuality()).toEqual({ key: "Auto" });
  });

  test("leaves the plugin's own settings as they are", () => {
    const locked = JSON.stringify({ defaultBitrate: { locked: true } });
    settings({ defaultBitrate: { key: "Max" } });
    data.set("STREAMYFIN_PLUGIN_SETTINGS", locked);

    runStorageMigrations(store);

    expect(data.get("STREAMYFIN_PLUGIN_SETTINGS")).toBe(locked);
  });

  test("leaves settings it cannot read for the settings to report", () => {
    data.set("settings", '{"defaultBitrate":');

    runStorageMigrations(store);

    expect(data.get("settings")).toBe('{"defaultBitrate":');
    expect(errors).toEqual([]);
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  test("has nothing to move on a device without settings", () => {
    runStorageMigrations(store);

    expect(data.has("settings")).toBe(false);
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });
});

describe("a default quality of the list before jellyfin-web's", () => {
  const APPLIED = "STREAMYFIN_PLUGIN_APPLIED_DEFAULTS";
  const qualityIn = (key: string) =>
    JSON.parse(data.get(key) as string).defaultBitrate;

  beforeEach(() => {
    data.set("storageSchemaVersion", 7);
  });

  test.each([
    ["8 Mb/s", 8_000_000, "8 Mbps", 8_000_000],
    ["4 Mb/s", 4_000_000, "4 Mbps", 4_000_000],
    ["2 Mb/s", 2_000_000, "1.5 Mbps", 1_500_000],
    ["1 Mb/s", 1_000_000, "720 kbps", 720_000],
    ["500 Kb/s", 500_000, "420 kbps", 420_000],
    ["250 Kb/s", 250_000, "420 kbps", 420_000],
    // One an admin typed, which the app stored under its number.
    ["25000000", 25_000_000, "20 Mbps", 20_000_000],
  ])("moves %s to the closest one below", (key, value, name, bitrate) => {
    data.set(
      "settings",
      JSON.stringify({ defaultBitrate: { key, value }, forwardSkipTime: 15 }),
    );

    runStorageMigrations(store);

    expect(qualityIn("settings")).toEqual({ key: name, value: bitrate });
    expect(JSON.parse(data.get("settings") as string).forwardSkipTime).toBe(15);
    expect(version()).toBe(LATEST_SCHEMA_VERSION);
  });

  test.each(["Auto", "Max"])("keeps %s", (key) => {
    const stored = JSON.stringify({ defaultBitrate: { key } });
    data.set("settings", stored);

    runStorageMigrations(store);

    expect(data.get("settings")).toBe(stored);
  });

  // Otherwise the plugin's default would look new, and go over what the user
  // picked since.
  test("moves the record of the plugin's default with it", () => {
    data.set("settings", JSON.stringify({ defaultBitrate: { key: "Max" } }));
    data.set(
      APPLIED,
      JSON.stringify({ defaultBitrate: { key: "2 Mb/s", value: 2_000_000 } }),
    );

    runStorageMigrations(store);

    expect(qualityIn("settings")).toEqual({ key: "Max" });
    expect(qualityIn(APPLIED)).toEqual({ key: "1.5 Mbps", value: 1_500_000 });
  });

  test("has nothing to move without a quality", () => {
    data.set("settings", "{}");

    runStorageMigrations(store);

    expect(data.get("settings")).toBe("{}");
    expect(data.has(APPLIED)).toBe(false);
  });
});

describe("the address of Streamystats", () => {
  const STATS = "https://stats.example";
  const read = (key: string) => JSON.parse(data.get(key) as string);

  beforeEach(() => {
    data.set("storageSchemaVersion", 5);
    data.set(
      "settings",
      JSON.stringify({
        streamyStatsServerUrl: STATS,
        searchEngine: "Streamystats",
      }),
    );
    // What the plugin's defaults seeded, one of them an address.
    data.set(
      "STREAMYFIN_PLUGIN_APPLIED_DEFAULTS",
      JSON.stringify({ streamyStatsServerUrl: STATS, skipIntro: "auto" }),
    );
  });

  test("goes to the account signed in, and leaves the device's settings", () => {
    data.set("token", "abc");
    data.set("user", JSON.stringify({ Id: "alice", ServerId: "home" }));

    runStorageMigrations(store);

    expect(read("settingsByAccount")).toEqual({
      "home:alice": {
        settings: { streamyStatsServerUrl: STATS },
        applied: { streamyStatsServerUrl: STATS },
      },
    });
    expect(read("settings")).toEqual({ searchEngine: "Streamystats" });
    expect(read("STREAMYFIN_PLUGIN_APPLIED_DEFAULTS")).toEqual({
      skipIntro: "auto",
    });
    // What the plugin gives is held back from the other accounts.
    expect(data.get("STREAMYFIN_PLUGIN_SETTINGS_ACCOUNT")).toBe("home:alice");
  });

  // Emptied by the user: seeded again, it would land over the next one typed.
  test("leaves the account the default of the server it emptied", () => {
    data.set("token", "abc");
    data.set("user", JSON.stringify({ Id: "alice", ServerId: "home" }));
    data.set("settings", JSON.stringify({ streamyStatsServerUrl: "" }));

    runStorageMigrations(store);

    expect(read("settingsByAccount")["home:alice"].applied).toEqual({
      streamyStatsServerUrl: STATS,
    });
  });

  // Nobody can say whose it is: kept for whoever signs in next, that
  // account's token would go to an address it never typed.
  test.each([
    ["nobody signed in", undefined],
    ["a user left behind without a session", { Id: "alice" }],
  ])("is dropped with %s", (_who, user) => {
    if (user) data.set("user", JSON.stringify(user));

    runStorageMigrations(store);

    expect(data.has("settingsByAccount")).toBe(false);
    expect(read("settings")).toEqual({ searchEngine: "Streamystats" });
    expect(read("STREAMYFIN_PLUGIN_APPLIED_DEFAULTS")).toEqual({
      skipIntro: "auto",
    });
  });

  // The device's copy is gone by then: the account's is the only one.
  test("stays with the account when the end of the move is tried again", () => {
    data.set("token", "abc");
    data.set("user", JSON.stringify({ Id: "alice", ServerId: "home" }));
    runStorageMigrations({
      ...store,
      set: (key, value) => {
        if (key === "STREAMYFIN_PLUGIN_APPLIED_DEFAULTS") {
          throw new Error("disk full");
        }
        store.set(key, value);
      },
    });
    expect(version()).toBe(5);

    runStorageMigrations(store);

    expect(read("settingsByAccount")["home:alice"]).toEqual({
      settings: { streamyStatsServerUrl: STATS },
      applied: { streamyStatsServerUrl: STATS },
    });
    expect(read("STREAMYFIN_PLUGIN_APPLIED_DEFAULTS")).toEqual({
      skipIntro: "auto",
    });
  });

  test("leaves a device that never had one as it is", () => {
    data.set("token", "abc");
    data.set("user", JSON.stringify({ Id: "alice", ServerId: "home" }));
    data.set("settings", JSON.stringify({ searchEngine: "Jellyfin" }));
    data.delete("STREAMYFIN_PLUGIN_APPLIED_DEFAULTS");

    runStorageMigrations(store);

    expect(data.has("settingsByAccount")).toBe(false);
    expect(read("settings")).toEqual({ searchEngine: "Jellyfin" });
  });

  // The integrations' headers went to whatever address was in force: they
  // still go there after the update, and nowhere else.
  test("is the one the custom headers may go to", () => {
    data.set(
      "settings",
      JSON.stringify({
        streamyStatsServerUrl: `${STATS}/base/`,
        seerrServerUrl: "",
      }),
    );
    data.set(
      "STREAMYFIN_PLUGIN_SETTINGS",
      JSON.stringify({
        streamyStatsServerUrl: { locked: false, value: "https://no.example" },
        seerrServerUrl: { locked: false, value: "https://seerr.example" },
      }),
    );

    runStorageMigrations(store);

    expect(read("custom_headers_origins_streamystats")).toEqual([STATS]);
    expect(read("custom_headers_origins_seerr")).toEqual([
      "https://seerr.example",
    ]);
  });

  test.each([
    [
      "the user's",
      { settings: { jellyseerrServerUrl: "https://seerr.example" } },
    ],
    [
      "the plugin's",
      {
        STREAMYFIN_PLUGIN_SETTINGS: {
          seerr: {
            serverUrl: { locked: true, value: "https://seerr.example" },
          },
        },
      },
    ],
  ])("is found under Seerr's earlier names, %s", (_, stored) => {
    for (const [key, value] of Object.entries(stored)) {
      data.set(key, JSON.stringify(value));
    }
    runStorageMigrations(store);
    expect(read("custom_headers_origins_seerr")).toContain(
      "https://seerr.example",
    );
  });

  // "Use the Jellyfin headers" agrees to those of that server, and no other's.
  test("is agreed to for the Jellyfin server connected too", () => {
    data.set("serverUrl", "https://jellyfin.example/base");
    runStorageMigrations(store);
    expect(read("custom_headers_origins_streamystats")).toEqual([
      STATS,
      `https://jellyfin.example/base ${STATS}`,
    ]);
  });

  test("lets the headers go nowhere when there is none", () => {
    data.set("settings", JSON.stringify({ streamyStatsServerUrl: "stats" }));
    runStorageMigrations(store);
    expect(
      [...data.keys()].filter((key) => key.startsWith("custom_headers_")),
    ).toEqual([]);
  });
});

describe("Marlin, which the app no longer searches through", () => {
  const MARLIN = "https://marlin.example";
  const STATS = "https://stats.example";
  const read = (key: string) => JSON.parse(data.get(key) as string);

  beforeEach(() => {
    data.set("storageSchemaVersion", 8);
    secureStoreValues.clear();
  });

  test("leaves the settings, and every account's", () => {
    data.set(
      "settings",
      JSON.stringify({ searchEngine: "Marlin", skipIntro: "none" }),
    );
    data.set(
      "STREAMYFIN_PLUGIN_APPLIED_DEFAULTS",
      JSON.stringify({ searchEngine: "Marlin", skipIntro: "auto" }),
    );
    data.set(
      "settingsByAccount",
      JSON.stringify({
        "home:alice": {
          settings: { streamyStatsServerUrl: STATS, marlinServerUrl: MARLIN },
          applied: { marlinServerUrl: MARLIN },
        },
        "home:bob": { settings: { marlinServerUrl: MARLIN } },
      }),
    );

    runStorageMigrations(store);

    expect(read("settings")).toEqual({ skipIntro: "none" });
    expect(read("STREAMYFIN_PLUGIN_APPLIED_DEFAULTS")).toEqual({
      skipIntro: "auto",
    });
    expect(read("settingsByAccount")).toEqual({
      "home:alice": { settings: { streamyStatsServerUrl: STATS }, applied: {} },
      "home:bob": { settings: {} },
    });
  });

  // 0.56 kept the address with the device's settings.
  test("leaves nothing of an update from 0.56", () => {
    data.set("storageSchemaVersion", 5);
    data.set("token", "abc");
    data.set("user", JSON.stringify({ Id: "alice", ServerId: "home" }));
    data.set(
      "settings",
      JSON.stringify({ searchEngine: "Marlin", marlinServerUrl: MARLIN }),
    );

    runStorageMigrations(store);

    expect(read("settings")).toEqual({});
    expect(JSON.stringify([...data])).not.toMatch(/marlin/i);
  });

  test("takes its custom headers along, secret values included", async () => {
    const row = (secureValueKey: string) => ({
      key: "X-Gate",
      value: "",
      enabled: true,
      secureValueKey,
    });
    secureStoreValues.set("marlin-secret", "s3cret");
    secureStoreValues.set("seerr-secret", "s3cret");
    for (const name of ["marlin", "seerr"]) {
      data.set(
        `custom_headers_config_${name}`,
        JSON.stringify({
          source: "custom",
          customHeaders: [row(`${name}-secret`)],
        }),
      );
      data.set(`custom_headers_origins_${name}`, JSON.stringify([MARLIN]));
    }

    runStorageMigrations(store);
    await Promise.resolve();

    expect([...secureStoreValues.keys()]).toEqual(["seerr-secret"]);
    expect(
      [...data.keys()].filter((key) => key.startsWith("custom_headers_")),
    ).toEqual(["custom_headers_config_seerr", "custom_headers_origins_seerr"]);
  });

  test("touches no one who searches through another engine", () => {
    const settings = JSON.stringify({ searchEngine: "Streamystats" });
    const byAccount = JSON.stringify({
      "home:alice": { settings: { streamyStatsServerUrl: STATS } },
    });
    data.set("settings", settings);
    data.set("settingsByAccount", byAccount);

    runStorageMigrations(store);

    expect(data.get("settings")).toBe(settings);
    expect(data.get("settingsByAccount")).toBe(byAccount);
  });
});
