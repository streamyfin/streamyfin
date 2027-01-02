import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConfigContext } from "expo/config";
import resolveConfig from "../app.config";
import {
  iosPermissionLocales,
  PERMISSION_TEXT_KEYS,
} from "./iosPermissionLocales";

const appJson = JSON.parse(
  readFileSync(join(__dirname, "../app.json"), "utf8"),
);

describe("the permission alerts of iOS", () => {
  const catalogue = (word: string) => ({
    permissions: {
      camera: `${word} camera`,
      local_network: `${word} network`,
      location: `${word} location`,
    },
  });

  test("say in English what the app itself declares", () => {
    const { ios, locales, plugins } = resolveConfig({
      config: structuredClone(appJson.expo),
    } as ConfigContext);
    const camera = plugins?.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === "expo-camera",
    ) as [string, { cameraPermission: string }];

    expect(locales?.en).toEqual({
      ios: {
        NSCameraUsageDescription: camera[1].cameraPermission,
        NSLocalNetworkUsageDescription:
          ios?.infoPlist?.NSLocalNetworkUsageDescription,
        NSLocationWhenInUseUsageDescription:
          ios?.infoPlist?.NSLocationWhenInUseUsageDescription,
      },
    });
  });

  test("follow the catalogues, under the names iOS gives the languages", () => {
    const locales = iosPermissionLocales({
      en: catalogue("en"),
      "fr-FR": catalogue("fr"),
      "no-NO": catalogue("no"),
      "pt-PT": catalogue("pt"),
      "zh-CN": catalogue("zh"),
    });

    expect(Object.keys(locales)).toEqual([
      "en",
      "fr",
      "nb",
      "pt-PT",
      "zh-Hans",
    ]);
    expect(locales.fr.ios).toEqual({
      NSCameraUsageDescription: "fr camera",
      NSLocalNetworkUsageDescription: "fr network",
      NSLocationWhenInUseUsageDescription: "fr location",
    });
    expect(Object.keys(locales.fr.ios)).toEqual(
      Object.keys(PERMISSION_TEXT_KEYS),
    );
  });

  test("stay in English for a language that lacks one of them", () => {
    const { permissions } = catalogue("de");
    expect(
      iosPermissionLocales({
        "de-DE": { permissions: { ...permissions, camera: "" } },
        "it-IT": {},
      }),
    ).toEqual({});
  });

  // React Native mirrors the whole app as soon as it declares one of these.
  test("declare no right to left language", () => {
    expect(
      iosPermissionLocales({
        "ar-SA": catalogue("ar"),
        "he-IL": catalogue("he"),
      }),
    ).toEqual({});
  });
});
