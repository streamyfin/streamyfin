import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AndroidConfig,
  type ConfigPlugin,
  withAndroidManifest,
  withAndroidStyles,
  withDangerousMod,
  withFinalizedMod,
} from "expo/config-plugins";
import {
  TV_LAUNCH_BACKGROUND_COLOR,
  TV_LAUNCH_LOGO_ASSET,
  TV_LAUNCH_LOGO_SIZE_DP,
} from "../constants/TVLaunch";

/**
 * Android 14+ TV creates no OS starting window, so `expo-splash-screen`'s
 * `OnPreDrawListener` freezes the launcher for 4+ seconds while Hermes and the
 * JS bundle initialize.
 *
 * On TV builds (`EXPO_TV=1`), this plugin:
 * 1. Copies the trimmed logo into `drawable-nodpi/tv_launch_logo.png` and
 *    generates a centered `120dp` `<layer-list>` drawable on `#010101`.
 * 2. Adds `Theme.App.TVLaunch` (inheriting `AppTheme`) using that drawable as
 *    `android:windowBackground` and applies it to `MainActivity`.
 * 3. Strips `SplashScreenManager.registerOnActivity(this)` from `MainActivity.kt`
 *    so `DecorView` draws the branded launch background immediately while the
 *    JS bundle loads, handing off seamlessly to `TVLaunchCover`.
 */
export const TV_LAUNCH_THEME_NAME = "Theme.App.TVLaunch";

const TV_LAUNCH_BACKGROUND_DRAWABLE = "tv_launch_background";
const TV_LAUNCH_LOGO_DRAWABLE = "tv_launch_logo";

export const buildTVLaunchBackgroundXml = (): string =>
  `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item>
    <shape android:shape="rectangle">
      <solid android:color="${TV_LAUNCH_BACKGROUND_COLOR}" />
    </shape>
  </item>
  <item
    android:width="${TV_LAUNCH_LOGO_SIZE_DP}dp"
    android:height="${TV_LAUNCH_LOGO_SIZE_DP}dp"
    android:gravity="center"
    android:drawable="@drawable/${TV_LAUNCH_LOGO_DRAWABLE}" />
</layer-list>
`;

export const stripSplashScreenRegistration = (source: string): string =>
  source
    .replace(
      /^import expo\.modules\.splashscreen\.SplashScreenManager\r?\n/gm,
      "",
    )
    .replace(
      /^[ \t]*\/\/ @generated begin expo-splashscreen[\s\S]*?\/\/ @generated end expo-splashscreen\r?\n?/gm,
      "",
    )
    .replace(
      /^[ \t]*SplashScreenManager\.registerOnActivity\(this\)\r?\n?/gm,
      "",
    );

export const applyTVLaunchTheme = (
  styles: AndroidConfig.Resources.ResourceXML,
): AndroidConfig.Resources.ResourceXML => {
  const existingStyles = styles.resources.style ?? [];
  const filtered = existingStyles.filter(
    (style) => style.$.name !== TV_LAUNCH_THEME_NAME,
  );
  filtered.push({
    $: { name: TV_LAUNCH_THEME_NAME, parent: "AppTheme" },
    item: [
      {
        $: { name: "android:windowBackground" },
        _: `@drawable/${TV_LAUNCH_BACKGROUND_DRAWABLE}`,
      },
    ],
  });
  styles.resources.style = filtered;
  return styles;
};

export const applyMainActivityTVTheme = (
  manifest: AndroidConfig.Manifest.AndroidManifest,
): AndroidConfig.Manifest.AndroidManifest => {
  const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  mainActivity.$["android:theme"] = `@style/${TV_LAUNCH_THEME_NAME}`;
  return manifest;
};

const withAndroidTVLaunchBackground: ConfigPlugin = (config) => {
  config = withDangerousMod(config, [
    "android",
    (modConfig) => {
      const resDir = join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
      );
      const nodpiDir = join(resDir, "drawable-nodpi");
      const drawableDir = join(resDir, "drawable");
      mkdirSync(nodpiDir, { recursive: true });
      mkdirSync(drawableDir, { recursive: true });

      copyFileSync(
        join(modConfig.modRequest.projectRoot, TV_LAUNCH_LOGO_ASSET),
        join(nodpiDir, `${TV_LAUNCH_LOGO_DRAWABLE}.png`),
      );
      writeFileSync(
        join(drawableDir, `${TV_LAUNCH_BACKGROUND_DRAWABLE}.xml`),
        buildTVLaunchBackgroundXml(),
        "utf8",
      );
      return modConfig;
    },
  ]);

  config = withAndroidStyles(config, (modConfig) => {
    modConfig.modResults = applyTVLaunchTheme(modConfig.modResults);
    return modConfig;
  });

  config = withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = applyMainActivityTVTheme(modConfig.modResults);
    return modConfig;
  });

  // Expo's splash-screen mod writes the registration into MainActivity first.
  return withFinalizedMod(config, [
    "android",
    async (modConfig) => {
      const { path, contents } = await AndroidConfig.Paths.getMainActivityAsync(
        modConfig.modRequest.projectRoot,
      );
      writeFileSync(path, stripSplashScreenRegistration(contents), "utf8");
      return modConfig;
    },
  ]);
};

export default withAndroidTVLaunchBackground;
