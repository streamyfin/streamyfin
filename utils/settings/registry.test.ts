import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SubtitlePlaybackMode } from "@jellyfin/sdk/lib/generated-client";
import { MUSIC_NORMALIZATION_MODES } from "@/constants/Music";
import { STILL_WATCHING_PRESET_ORDER } from "@/constants/StillWatching";
import { stubReactNative } from "@/test-utils/reactNative";
import en from "@/translations/en.json";
import type { PluginLockableSettings } from "@/utils/atoms/settings";
import {
  hasMeaningfulSettingValue,
  pendingPluginDefaults,
  SENSITIVE_SETTING_KEYS,
} from "@/utils/atoms/settingsOverrides";
import { settingsTextKeys } from "./layout";
import {
  defaultFor,
  isInternal,
  PENDING_TV_PLAYER_PROOF,
  PENDING_TV_SEERR_SIGN_IN,
  RETIRED_SETTINGS,
  SETTINGS_REGISTRY,
} from "./registry";
import {
  PLATFORM_FAMILIES,
  type PlatformFamily,
  type SettingEntry,
  type SettingKey,
  type SettingsRegistry,
} from "./types";

// The real settings module, for its defaults and enums. These two reach native
// code at import and settings.ts only needs them to exist.
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));
// useMediaPreferences reaches the provider tree; only its key list is read.
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
}));
jest.mock("@/hooks/useNetworkAwareQueryClient", () => ({}));

type SettingsModule = typeof import("@/utils/atoms/settings");

const PLATFORM_STUBS: Record<
  PlatformFamily,
  { OS: "ios" | "android"; isTV: boolean }
> = {
  ios: { OS: "ios", isTV: false },
  android: { OS: "android", isTV: false },
  tvos: { OS: "ios", isTV: true },
  androidtv: { OS: "android", isTV: true },
};

// settings.ts reads the platform when it loads, so each platform gets a fresh copy.
const settingsOn = (platform: PlatformFamily): SettingsModule => {
  let loaded: SettingsModule | undefined;
  jest.isolateModules(() => {
    stubReactNative(PLATFORM_STUBS[platform]);
    loaded = require("@/utils/atoms/settings") as SettingsModule;
  });
  return loaded as SettingsModule;
};

const settings = settingsOn("ios");
const keys = Object.keys(SETTINGS_REGISTRY) as SettingKey[];
const entries = keys.map(
  (key) => [key, SETTINGS_REGISTRY[key] as SettingEntry<SettingKey>] as const,
);
const displayed = entries.filter(([, entry]) => !isInternal(entry));

const flatten = (tree: object, prefix = ""): string[] =>
  Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "object" && value !== null
      ? flatten(value, `${prefix}${key}.`)
      : [`${prefix}${key}`],
  );

describe("the settings registry", () => {
  it("has one entry per setting, four of them internal", () => {
    expect(keys).toHaveLength(108);
    // The compiler holds the registry to `Settings`; this holds it to the defaults.
    expect(
      Object.keys(settings.defaultValues).filter(
        (key) => !(key in SETTINGS_REGISTRY),
      ),
    ).toEqual([]);
    expect(
      entries
        .filter(([, entry]) => isInternal(entry))
        .map(([key]) => key)
        .sort(),
    ).toEqual([
      "home",
      "libraryOptions",
      "playbackSpeedPerMedia",
      "playbackSpeedPerShow",
    ]);
    expect(displayed).toHaveLength(104);
  });

  describe.each(PLATFORM_FAMILIES)("on %s", (platform) => {
    const onPlatform = settingsOn(platform);

    it.each(keys)("starts %s from the app's default", (key) => {
      expect(defaultFor(key, platform)).toEqual(onPlatform.defaultValues[key]);
    });
  });

  it.each(entries)("gives %s a value kind its default fits", (_key, entry) => {
    const value = entry.default;
    if (value === undefined || value === null) return;
    const fits = {
      boolean: typeof value === "boolean",
      integer: Number.isInteger(value),
      decimal: typeof value === "number",
      text: typeof value === "string",
      enum: typeof value === "string" || typeof value === "number",
      list: Array.isArray(value),
      object: typeof value === "object" && !Array.isArray(value),
    };
    expect(fits[entry.kind]).toBe(true);
  });

  it.each(displayed)("says why %s is hidden where it is", (_key, entry) => {
    if (isInternal(entry)) return;
    for (const platform of PLATFORM_FAMILIES) {
      const shown = entry.platforms[platform];
      expect(shown === true || shown.trim().length > 0).toBe(true);
    }
  });

  it.each(entries)("says why %s cannot be locked", (_key, entry) => {
    expect(entry.lockable === true || entry.lockable.trim().length > 0).toBe(
      true,
    );
  });

  it.each(entries.filter(([, entry]) => isInternal(entry)))(
    "says why %s is internal",
    (_key, entry) => {
      expect(isInternal(entry) && entry.internal.trim().length > 0).toBe(true);
    },
  );

  it("keeps the skip lengths and the default speed off the TV until its players apply them", () => {
    for (const key of [
      "forwardSkipTime",
      "rewindSkipTime",
      "defaultPlaybackSpeed",
    ] as const) {
      const entry = SETTINGS_REGISTRY[key];
      expect(!isInternal(entry) && entry.platforms.tvos).toBe(
        PENDING_TV_PLAYER_PROOF,
      );
      expect(!isInternal(entry) && entry.platforms.androidtv).toBe(
        PENDING_TV_PLAYER_PROOF,
      );
    }
  });

  it("keeps Seerr's sign-in off the TV until it has rows that sign in", () => {
    for (const key of [
      "seerrServerUrl",
      "seerrApiKey",
      "autoLoginSeerr",
    ] as const) {
      const entry = SETTINGS_REGISTRY[key];
      expect(!isInternal(entry) && entry.platforms).toMatchObject({
        ios: true,
        android: true,
        tvos: PENDING_TV_SEERR_SIGN_IN,
        androidtv: PENDING_TV_SEERR_SIGN_IN,
      });
    }
  });

  it("gives Android TV one row for its engine, and lets an admin lock it", () => {
    const { videoPlayer, videoEngineAndroidTV } = SETTINGS_REGISTRY;
    if (isInternal(videoPlayer) || isInternal(videoEngineAndroidTV)) {
      throw new Error("neither the player nor the engine is internal");
    }
    const shownOn = (entry: { platforms: object }) =>
      Object.entries(entry.platforms)
        .filter(([, shown]) => shown === true)
        .map(([platform]) => platform);

    expect(shownOn(videoPlayer)).toEqual(["ios", "android"]);
    expect(shownOn(videoEngineAndroidTV)).toEqual(["androidtv"]);
    expect(videoEngineAndroidTV.lockable).toBe(true);
    expect(videoEngineAndroidTV.plugin?.notDeclared).toBeUndefined();
  });

  it("marks as secret exactly the settings the app keeps out of its logs", () => {
    const secrets = displayed
      .filter(([, entry]) => !isInternal(entry) && entry.secret === true)
      .map(([key]) => key);
    expect(secrets.sort()).toEqual([...SENSITIVE_SETTING_KEYS].sort());
  });

  it("writes through the Jellyfin profile exactly the settings mirrored there", () => {
    const { SERVER_BACKED_KEYS } = require("@/hooks/useMediaPreferences");
    const shared = displayed
      .filter(([, entry]) => !isInternal(entry) && entry.write === "media")
      .map(([key]) => key);
    expect(shared.sort()).toEqual([...SERVER_BACKED_KEYS].sort());
  });

  const numericMembers = (enumObject: object) =>
    Object.values(enumObject).filter((value) => typeof value === "number");

  // Every member of each enumeration is offered, or named as not offered.
  it.each<[SettingKey, PlatformFamily, readonly unknown[]]>([
    ["videoPlayer", "ios", numericMembers(settings.VideoPlayer)],
    ["videoEngineAndroidTV", "androidtv", ["mpv", "exoplayer"]],
    ["tvTypographyScale", "tvos", Object.values(settings.TVTypographyScale)],
    ["audioTranscodeMode", "ios", Object.values(settings.AudioTranscodeMode)],
    ["inactivityTimeout", "tvos", numericMembers(settings.InactivityTimeout)],
    ["subtitleMode", "ios", Object.values(SubtitlePlaybackMode)],
    [
      "defaultVideoOrientation",
      "ios",
      Object.keys(settings.ScreenOrientationEnum).map(Number),
    ],
    ["stillWatchingPreset", "ios", STILL_WATCHING_PRESET_ORDER],
    ["musicNormalizationMode", "ios", MUSIC_NORMALIZATION_MODES],
  ])("offers every member for %s on %s", (key, platform, members) => {
    const entry = SETTINGS_REGISTRY[key];
    if (isInternal(entry)) throw new Error(`${key} is internal`);
    const control = entry.variants?.[platform]?.control ?? entry.control;
    if (control.kind !== "select" || !("options" in control)) {
      throw new Error(`${key} is not a select with its own choices`);
    }
    const offered = control.options.map((option) => option.value);
    const notOffered = control.unoffered?.values ?? [];
    expect([...offered, ...notOffered].sort()).toEqual([...members].sort());
    expect(new Set(offered).size).toBe(offered.length);
    if (notOffered.length > 0) {
      expect(control.unoffered?.reason.trim().length).toBeGreaterThan(0);
    }
  });

  it("names every text it shows in en.json", () => {
    const known = new Set(flatten(en));
    expect(settingsTextKeys().filter((key) => !known.has(key))).toEqual([]);
  });

  // Each choice turned on there is taken away: a title that only names the list
  // reads as what is shown.
  it.each(
    displayed.flatMap(([key, entry]) =>
      !isInternal(entry) &&
      key.startsWith("hidden") &&
      entry.control.kind === "multiselect"
        ? [[key, entry.titleKey] as const]
        : [],
    ),
  )("says in its title that %s hides what is chosen", (_key, titleKey) => {
    const title = titleKey
      .split(".")
      .reduce<unknown>((node, part) => Object(node)[part], en);
    expect(title).toMatch(/^Hide /);
  });

  // An unlocked value the app never seeds is never applied: with a default
  // that is never empty, it is no fallback either. The row model reads
  // `onlyLocked` to reset those to the app's own, so it must name exactly
  // them (the remote quality since plugin #320 declares it, crash reports S48).
  it("applies only locked exactly the settings the app never takes unlocked", () => {
    const neverSeeded = displayed
      .filter(
        ([key, entry]) =>
          !isInternal(entry) &&
          entry.secret !== true &&
          hasMeaningfulSettingValue(settings.defaultValues[key]),
      )
      .filter(([key]) => {
        const unlocked = {
          [key]: { value: settings.defaultValues[key], locked: false },
        } as unknown as PluginLockableSettings;
        const seeded = pendingPluginDefaults(
          unlocked,
          {},
          settings.readPluginValue,
        );
        return Object.keys(seeded).length === 0;
      })
      .map(([key]) => key);

    expect(
      entries
        .filter(([, entry]) => entry.plugin?.onlyLocked !== undefined)
        .map(([key]) => key),
    ).toEqual(neverSeeded);
  });

  it("keeps the two settings the plugin still serves to older apps", () => {
    expect(RETIRED_SETTINGS).toEqual([
      expect.objectContaining({
        key: "enableH265ForChromecast",
        default: false,
      }),
      expect.objectContaining({ key: "maxAutoPlayEpisodeCount", default: 3 }),
    ]);
    for (const retired of RETIRED_SETTINGS) {
      expect(retired.key in SETTINGS_REGISTRY).toBe(false);
      expect(retired.reason.trim().length).toBeGreaterThan(0);
    }
  });
});

// The registry is read by scripts and tests outside the app: no import of it
// may reach React Native.
describe("the registry's imports", () => {
  const ROOT = resolve(__dirname, "../..");
  const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];
  // Value imports only: a type import is erased at build time.
  const IMPORT =
    /^(?:import|export)\s(?!type\s)[^;]*?from\s+["']([^"']+)["']/gm;
  const SIDE_EFFECT_IMPORT = /^import\s+["']([^"']+)["']/gm;

  const resolveLocal = (from: string, specifier: string): string | null => {
    let base: string;
    if (specifier.startsWith("@/")) base = join(ROOT, specifier.slice(2));
    else if (specifier.startsWith("."))
      base = resolve(dirname(from), specifier);
    else return null;
    for (const ext of EXTENSIONS) {
      const candidate = base + ext;
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate;
      }
    }
    return null;
  };

  // Every package reached from `entry`, with the chain of local files that leads to it.
  const packagesReached = (entry: string): Map<string, string[]> => {
    const reached = new Map<string, string[]>();
    const seen = new Set<string>([entry]);
    const queue: string[][] = [[entry]];
    while (queue.length > 0) {
      const chain = queue.shift() as string[];
      const file = chain[chain.length - 1];
      const source = readFileSync(file, "utf8");
      for (const match of [
        ...source.matchAll(IMPORT),
        ...source.matchAll(SIDE_EFFECT_IMPORT),
      ]) {
        const specifier = match[1];
        const local = resolveLocal(file, specifier);
        if (local === null) {
          if (!reached.has(specifier)) {
            reached.set(
              specifier,
              chain.map((step) => step.slice(ROOT.length + 1)),
            );
          }
          continue;
        }
        if (seen.has(local)) continue;
        seen.add(local);
        queue.push([...chain, local]);
      }
    }
    return reached;
  };

  it.each([
    "utils/settings/registry.ts",
    "utils/settings/layout.ts",
    "utils/settings/rowModel.ts",
  ])("never reach react-native from %s", (entry) => {
    const reached = packagesReached(join(ROOT, entry));
    const native = [...reached].filter(
      ([specifier]) =>
        specifier === "react-native" ||
        specifier.startsWith("react-native/") ||
        specifier.startsWith("expo"),
    );
    expect(native).toEqual([]);
  });
});

// The compiler holds the registry to `Settings`: `bun run typecheck` fails when
// either directive below stops being needed.
type WithoutHome = Omit<SettingsRegistry, "home">;

it("names every setting and nothing else, for the compiler", () => {
  // @ts-expect-error a setting without its entry
  const missingEntry: SettingsRegistry = {} as WithoutHome;
  const unknownEntry: SettingsRegistry = {
    ...SETTINGS_REGISTRY,
    // @ts-expect-error an entry for a key Settings does not have
    notASetting: SETTINGS_REGISTRY.home,
  };
  expect([missingEntry, unknownEntry]).toHaveLength(2);
});
