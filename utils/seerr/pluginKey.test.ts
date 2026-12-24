import type { PluginLockableSettings } from "@/utils/atoms/settings";
import { seerrKeyFor } from "./pluginKey";

const plugin = (settings: Record<string, unknown>) =>
  settings as unknown as PluginLockableSettings;
const PLUGIN = plugin({
  seerrServerUrl: { locked: false, value: "https://seerr.test" },
  seerrApiKey: { locked: false, value: "admin-key" },
});

describe("seerrKeyFor", () => {
  test.each(["https://seerr.test", "https://Seerr.test:443/"])(
    "sends the plugin's key to the plugin's address, written %s",
    (address) => {
      expect(seerrKeyFor(address, "admin-key", PLUGIN)).toBe("admin-key");
    },
  );

  test("keeps the plugin's key from another address", () => {
    expect(
      seerrKeyFor("https://own.test", "admin-key", PLUGIN),
    ).toBeUndefined();
  });

  // The form is filled in with the plugin's key, and earlier builds saved it.
  test("knows the plugin's key with spaces around", () => {
    expect(
      seerrKeyFor("https://own.test", " admin-key ", PLUGIN),
    ).toBeUndefined();
  });

  test("keeps it back when the plugin gives a key and no address", () => {
    const keyAlone = plugin({
      seerrApiKey: { locked: true, value: "admin-key" },
    });
    expect(
      seerrKeyFor("https://own.test", "admin-key", keyAlone),
    ).toBeUndefined();
  });

  test.each([
    ["with a plugin", PLUGIN],
    ["without one", undefined],
  ])("sends the user's own key to their address, %s", (_what, given) => {
    expect(seerrKeyFor("https://own.test", " my-key ", given)).toBe("my-key");
  });

  test.each([undefined, "", "  "])("has no key to send for %p", (key) => {
    expect(seerrKeyFor("https://seerr.test", key, PLUGIN)).toBeUndefined();
  });
});
