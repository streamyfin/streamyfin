import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { ExpoConfig } from "expo/config";
import resolveConfig from "../app.config";
import appJson from "../app.json";

// Run the installed SDK resolver with Node's loader, outside Jest's native mocks.
const nativeRequire = createRequire(__filename);
const { queryAutolinkingModulesFromProjectAsync } = nativeRequire(
  "expo-modules-autolinking/exports",
) as typeof import("expo-modules-autolinking/exports");

// Only the native-file I/O boundary is replaced; the registered plugin runs.
jest.mock("expo/config-plugins", () => ({
  withSettingsGradle: (config: object, action: (mod: object) => object) => ({
    ...config,
    androidMod: action({
      modResults: {
        contents: "expoAutolinking.useExpoModules()\n",
        language: "groovy",
      },
    }),
  }),
  withPodfile: (config: object, action: (mod: object) => object) => ({
    ...config,
    iosMod: action({
      modResults: {
        contents: "target 'Streamyfin' do\n  use_expo_modules!\nend\n",
        language: "ruby",
      },
    }),
  }),
}));

const phoneOnly = [
  "expo-notifications",
  "react-native-image-colors",
  "expo-sharing",
  "expo-haptics",
  "expo-brightness",
  "expo-screen-orientation",
  "expo-location",
];

function nativeExclusions(
  tv: boolean,
  platform: "android" | "apple",
): string[] {
  const previous = process.env.EXPO_TV;
  process.env.EXPO_TV = tv ? "1" : "0";
  try {
    const config = resolveConfig({
      config: structuredClone(appJson.expo) as ExpoConfig,
      projectRoot: resolve(__dirname, ".."),
      staticConfigPath: resolve(__dirname, "../app.json"),
      packageJsonPath: resolve(__dirname, "../package.json"),
    });
    const pluginPath = config.plugins?.find(
      (plugin) => plugin === "./plugins/withTVAutolinking.ts",
    );
    if (!pluginPath) return [];
    const plugin = require("./withTVAutolinking").default;
    const result = plugin(config);
    const source =
      platform === "android"
        ? result.androidMod.modResults.contents
        : result.iosMod.modResults.contents;
    const list =
      platform === "android"
        ? source.match(/expoAutolinking.exclude = (\[[^\n]*\])/)
        : source.match(/use_expo_modules!\(:exclude => (\[[^\n]*\])\)/);
    expect(list).not.toBeNull();
    return JSON.parse(list[1]);
  } finally {
    if (previous === undefined) delete process.env.EXPO_TV;
    else process.env.EXPO_TV = previous;
  }
}

describe.each(["android", "apple"] as const)(
  "Expo native modules on %s",
  (platform) => {
    test("links phone-only modules on mobile and excludes them on TV", async () => {
      const resolveNames = async (tv: boolean) => {
        const modules = await queryAutolinkingModulesFromProjectAsync(
          resolve(__dirname, ".."),
          {
            platform,
            exclude: nativeExclusions(tv, platform),
          },
        );
        return modules.map((module) => module.packageName).sort();
      };
      const mobile = await resolveNames(false);
      const tv = await resolveNames(true);
      expect(mobile).toEqual(expect.arrayContaining(phoneOnly));
      expect(tv).toEqual(mobile.filter((name) => !phoneOnly.includes(name)));
      expect(tv).toEqual(
        expect.arrayContaining(["expo", "expo-image", "expo-file-system"]),
      );
    });
  },
);

describe.each(["android", "apple"] as const)(
  "native autolinking configuration on %s",
  (platform) => {
    const source =
      platform === "android"
        ? "// other settings\nexpoAutolinking.useExpoModules()\n"
        : "target 'Streamyfin' do\n  use_expo_modules!\nend\n";

    test("keeps the exclusion configuration stable across repeated prebuilds", () => {
      const { excludeTVExpoModules } = require("./withTVAutolinking");
      const once = excludeTVExpoModules(source, platform);
      expect(excludeTVExpoModules(once, platform)).toBe(once);
      expect(once).toContain(
        platform === "android" ? "// other settings" : "target 'Streamyfin' do",
      );
    });

    test("fails prebuild if the SDK changes its autolinking entry point", () => {
      const { excludeTVExpoModules } = require("./withTVAutolinking");
      expect(() =>
        excludeTVExpoModules("unrecognized template", platform),
      ).toThrow("autolinking entry point changed");
    });
  },
);
