import {
  assertCastOptions,
  CAST_BETA_APP_ID_PLIST_KEY,
  CAST_BETA_APP_ID_STRING,
  CAST_DEFAULT_CHANNEL_PLIST_KEY,
  CAST_DEFAULT_CHANNEL_STRING,
  CAST_STABLE_APP_ID_PLIST_KEY,
  CAST_STABLE_APP_ID_STRING,
  castBonjourServices,
  type WithCastOptions,
} from "./withCast";

// expo/config-plugins pulls in the xcode package, which Jest cannot parse;
// only the pure helpers are under test here, the mods run at prebuild.
jest.mock("expo/config-plugins", () => ({
  AndroidConfig: {
    Strings: { setStringItem: (_items: unknown, xml: unknown) => xml },
  },
  withInfoPlist: (config: unknown) => config,
  withStringsXml: (config: unknown) => config,
}));

const STABLE_ID = "A".repeat(8);
const BETA_ID = "B".repeat(8);
const valid: WithCastOptions = {
  stableAppId: STABLE_ID,
  betaAppId: BETA_ID,
  defaultChannel: "beta",
};

test("adds each receiver's Bonjour service once", () => {
  expect(
    castBonjourServices(["_expo._tcp"], [STABLE_ID, BETA_ID, STABLE_ID]),
  ).toEqual([
    "_expo._tcp",
    "_googlecast._tcp",
    `_${STABLE_ID}._googlecast._tcp`,
    `_${BETA_ID}._googlecast._tcp`,
  ]);
  expect(castBonjourServices(undefined, [STABLE_ID, STABLE_ID])).toEqual([
    "_googlecast._tcp",
    `_${STABLE_ID}._googlecast._tcp`,
  ]);
});

test("accepts two well-formed ids and a known channel", () => {
  expect(() => assertCastOptions(valid)).not.toThrow();
});

test.each([
  ["stableAppId", { stableAppId: "aaaaaaaa" }],
  ["betaAppId", { betaAppId: "AAAAAAA" }],
  ["betaAppId", { betaAppId: "" }],
  ["defaultChannel", { defaultChannel: "canary" }],
])("refuses a malformed %s", (field, patch) => {
  expect(() =>
    assertCastOptions({ ...valid, ...patch } as WithCastOptions),
  ).toThrow(field);
});

test("names the keys the native side reads", () => {
  expect(CAST_STABLE_APP_ID_PLIST_KEY).toBe("StreamyfinCastStableAppId");
  expect(CAST_BETA_APP_ID_PLIST_KEY).toBe("StreamyfinCastBetaAppId");
  expect(CAST_DEFAULT_CHANNEL_PLIST_KEY).toBe("StreamyfinCastDefaultChannel");
  expect(CAST_STABLE_APP_ID_STRING).toBe("streamyfin_cast_stable_app_id");
  expect(CAST_BETA_APP_ID_STRING).toBe("streamyfin_cast_beta_app_id");
  expect(CAST_DEFAULT_CHANNEL_STRING).toBe("streamyfin_cast_default_channel");
});
