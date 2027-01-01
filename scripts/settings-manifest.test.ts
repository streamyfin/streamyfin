import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import {
  buildSettingsManifest,
  SETTINGS_MANIFEST_PATH,
  serializeManifest,
  toLegacyEntries,
} from "./settings-manifest";

// Built in this process rather than by running the command: a child spawned
// from a test can get dead stdio (bun-test-discovery-leaks-fds).
const manifest = buildSettingsManifest();
// What the plugin reads: the file, not the object that wrote it.
const written = JSON.parse(serializeManifest(manifest));
const legacy = toLegacyEntries(written);

const setting = (key: string) =>
  manifest.settings.find((one) => one.key === key);
const keysWhere = (
  test: (one: (typeof manifest.settings)[number]) => unknown,
) => manifest.settings.filter(test).map((one) => one.key);

/** Each member of `type Settings`, with its text, whitespace collapsed. */
const settingsTypeTexts = (): [string, string][] => {
  const path = join(__dirname, "..", "utils", "atoms", "settings.ts");
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const shape = source.statements.find(
    (statement): statement is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(statement) &&
      statement.name.text === "Settings",
  )?.type;
  if (!shape || !ts.isTypeLiteralNode(shape)) return [];
  return shape.members
    .filter(ts.isPropertySignature)
    .map((member) => [
      member.name.getText(source),
      member.type?.getText(source).replace(/\s+/g, " ") ?? "",
    ]);
};

describe("the settings manifest", () => {
  it("is the committed file", () => {
    const committed = readFileSync(
      join(__dirname, "..", SETTINGS_MANIFEST_PATH),
      "utf8",
    );
    expect(
      committed === serializeManifest(manifest)
        ? "current"
        : `${SETTINGS_MANIFEST_PATH} is stale: run \`bun run settings:manifest\` and commit it`,
    ).toBe("current");
  });

  it("says no more and no less than its file", () => {
    expect(written).toStrictEqual(manifest);
  });

  it("is schema 1", () => {
    expect(manifest.schema).toBe(1);
  });

  it("lists the settings sorted by key", () => {
    const keys = manifest.settings.map((one) => one.key);
    expect(keys).toEqual([...keys].sort());
  });

  // remotePlaybackQuality left this list when the plugin declared it (plugin #320).
  const UNDECLARED = [
    "playbackSpeedPerMedia",
    "playbackSpeedPerShow",
    "videoPlayer",
  ];

  it("declares every setting but three", () => {
    expect(keysWhere((one) => !one.declared)).toEqual(UNDECLARED);
    expect(keysWhere((one) => one.notDeclaredReason !== null)).toEqual(
      UNDECLARED,
    );
  });

  it.each(UNDECLARED)("says why the plugin does not declare %s", (key) => {
    expect(setting(key)?.notDeclaredReason).toMatch(/\w/);
  });

  it("marks the two secrets", () => {
    expect(keysWhere((one) => one.secret)).toEqual([
      "openSubtitlesApiKey",
      "seerrApiKey",
    ]);
  });

  // An admin form reads this to offer no unlocked value for them.
  it("says which settings the app takes from the plugin only when locked", () => {
    expect(
      written.settings
        .filter((one: { onlyLocked: unknown }) => one.onlyLocked !== null)
        .map((one: { key: string; onlyLocked: unknown }) => [
          one.key,
          one.onlyLocked,
        ]),
    ).toEqual([
      ["remotePlaybackQuality", expect.stringMatching(/\w/)],
      ["sentryEnabled", expect.stringMatching(/\w/)],
    ]);
  });

  it.each([
    ["autoLoginSeerr", ["autoLoginJellyseerr", "seerr.autoLogin"]],
    ["seerrApiKey", ["jellyseerrApiKey", "seerr.apiKey"]],
    ["seerrServerUrl", ["jellyseerrServerUrl", "seerr.serverUrl"]],
  ])("reads %s under its older names too", (key, names) => {
    expect(setting(key)?.wireNames).toEqual(names);
  });

  it("gives older names to the three Seerr settings only", () => {
    expect(keysWhere((one) => one.wireNames)).toEqual([
      "autoLoginSeerr",
      "seerrApiKey",
      "seerrServerUrl",
    ]);
  });

  it("sends the subtitle size as a percentage, and nothing else reshaped", () => {
    expect(setting("subtitleSize")?.wireDefault).toBe(100);
    expect(keysWhere((one) => one.wireDefault !== null)).toEqual([
      "subtitleSize",
    ]);
  });

  it("keeps serving the settings the apps in the field still read", () => {
    expect(manifest.retired).toEqual([
      {
        key: "enableH265ForChromecast",
        default: false,
        reason: expect.stringMatching(/\w/),
      },
      {
        key: "hideRemoteSessionButton",
        default: false,
        reason: expect.stringMatching(/\w/),
      },
      {
        key: "maxAutoPlayEpisodeCount",
        default: 3,
        reason: expect.stringMatching(/\w/),
      },
    ]);
  });

  // The registry restates each type as text for the plugin, until `type
  // Settings` is derived from the registry; this holds the two together.
  describe("type", () => {
    const members = settingsTypeTexts();

    it("has one setting per member of type Settings", () => {
      expect(manifest.settings.map((one) => one.key)).toEqual(
        members.map(([key]) => key).sort(),
      );
    });

    it.each(members)("is the text of %s in type Settings", (key, text) => {
      expect(setting(key)?.type).toBe(text);
    });
  });
});

// The plugin's AppSettingsManifest.json, as its generator writes it today.
describe("the projection for the plugin", () => {
  const NINE = [
    "key",
    "type",
    "default",
    "hasDefault",
    "noDefaultReason",
    "wireDefault",
    "wireNote",
    "wireNames",
    "options",
  ];

  it("keeps every setting, in the manifest's order", () => {
    expect(legacy.map((entry) => entry.key)).toEqual(
      manifest.settings.map((one) => one.key),
    );
  });

  // Expected from the manifest, not from the projection: a field it drops or
  // fills with another one's value has to fail here.
  it.each(legacy.map((entry, index) => [entry.key, entry, index] as const))(
    "writes %s with the manifest's nine fields in order, and nothing else",
    (_key, entry, index) => {
      const source = written.settings[index];
      expect(Object.keys(entry).slice(0, 7)).toEqual(NINE.slice(0, 7));
      expect(Object.entries(entry)).toEqual(
        NINE.filter((field) => field in source).map((field) => [
          field,
          source[field],
        ]),
      );
    },
  );

  const WITH_OPTIONS = [
    "castReceiverChannel",
    "hiddenHomeHeroMediaTypes",
    "hiddenHomeHeroSections",
    "preferedLanguage",
  ];

  it("gives options to the four settings the plugin lists them for, and no other", () => {
    expect(
      legacy.filter((entry) => "options" in entry).map((entry) => entry.key),
    ).toEqual(WITH_OPTIONS);
  });

  it.each(WITH_OPTIONS)("lists the options of %s by value", (key) => {
    const values = (
      legacy.find((entry) => entry.key === key)?.options ?? []
    ).map((option) => option.value);
    expect(values.length).toBeGreaterThan(1);
    expect(values).toEqual([...values].sort());
  });
});
