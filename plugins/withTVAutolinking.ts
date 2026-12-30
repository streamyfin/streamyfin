import {
  type ConfigPlugin,
  withPodfile,
  withSettingsGradle,
} from "expo/config-plugins";

// Expo modules do not read react-native.config.js exclusions. Keep this at
// the native autolinking entry points so package.json remains valid for mobile.
// https://docs.expo.dev/modules/autolinking/#configuration
const PHONE_ONLY_EXPO_MODULES = [
  "expo-notifications",
  "react-native-image-colors",
  "expo-sharing",
  "expo-haptics",
  "expo-brightness",
  "expo-screen-orientation",
  "expo-location",
];

export function excludeTVExpoModules(
  source: string,
  platform: "android" | "apple",
): string {
  const exclusions = JSON.stringify(PHONE_ONLY_EXPO_MODULES);
  // Match the template call or our previous output, making prebuild repeatable.
  const anchor =
    platform === "android"
      ? /^(?:expoAutolinking\.exclude = \[[^\r\n]*\]\r?\n)?expoAutolinking\.useExpoModules\(\)[ \t]*$/m
      : /^([ \t]*)use_expo_modules!(?:\(:exclude => \[[^\r\n]*\]\))?[ \t]*$/m;
  if (!anchor.test(source)) {
    throw new Error(
      `Cannot configure TV Expo exclusions: ${platform} autolinking entry point changed`,
    );
  }
  return source.replace(
    anchor,
    platform === "android"
      ? `expoAutolinking.exclude = ${exclusions}\nexpoAutolinking.useExpoModules()`
      : `$1use_expo_modules!(:exclude => ${exclusions})`,
  );
}

const withTVAutolinking: ConfigPlugin = (config) => {
  config = withSettingsGradle(config, (mod) => {
    mod.modResults.contents = excludeTVExpoModules(
      mod.modResults.contents,
      "android",
    );
    return mod;
  });
  return withPodfile(config, (mod) => {
    mod.modResults.contents = excludeTVExpoModules(
      mod.modResults.contents,
      "apple",
    );
    return mod;
  });
};

export default withTVAutolinking;
