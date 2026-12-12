import {
  applyMainActivityTVTheme,
  applyTVLaunchTheme,
  buildTVLaunchBackgroundXml,
  stripSplashScreenRegistration,
  TV_LAUNCH_THEME_NAME,
} from "./withAndroidTVLaunchBackground";

// expo/config-plugins pulls in the xcode package, which Jest cannot parse;
// only the pure helpers are under test here, the mods run at prebuild.
jest.mock("expo/config-plugins", () => ({
  AndroidConfig: {
    Manifest: {
      getMainActivityOrThrow: (manifest: {
        manifest: { application: Array<{ activity: unknown[] }> };
      }) => manifest.manifest.application[0].activity[0],
    },
  },
  withAndroidManifest: (config: unknown) => config,
  withAndroidStyles: (config: unknown) => config,
  withDangerousMod: (config: unknown) => config,
  withFinalizedMod: (config: unknown) => config,
}));

const SAMPLE_MAIN_ACTIVITY = `package com.fredrikburmester.streamyfin
import expo.modules.splashscreen.SplashScreenManager

import android.os.Build
import android.os.Bundle

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // @generated begin expo-splashscreen - expo prebuild (DO NOT MODIFY) sync-f3ff59a738c56c9a6119210cb55f0b613eb8b6af
    SplashScreenManager.registerOnActivity(this)
    // @generated end expo-splashscreen
    super.onCreate(null)
  }
}`;

test("builds a centered 120dp layer-list drawable on #010101", () => {
  const xml = buildTVLaunchBackgroundXml();

  expect(xml).toContain('android:color="#010101"');
  expect(xml).toContain('android:width="120dp"');
  expect(xml).toContain('android:height="120dp"');
  expect(xml).toContain('android:gravity="center"');
  expect(xml).toContain('android:drawable="@drawable/tv_launch_logo"');
});

test("strips expo-splash-screen registration from MainActivity.kt", () => {
  const stripped = stripSplashScreenRegistration(SAMPLE_MAIN_ACTIVITY);

  expect(stripped).not.toContain("SplashScreenManager");
  expect(stripped).not.toContain("expo-splashscreen");
  expect(stripped).toContain("super.onCreate(null)");
  // Idempotent on repeat runs.
  expect(stripSplashScreenRegistration(stripped)).toBe(stripped);
});

test("adds Theme.App.TVLaunch inheriting AppTheme with the launch drawable once", () => {
  const styles = {
    resources: {
      style: [
        {
          $: { name: "AppTheme", parent: "Theme.EdgeToEdge.Material3" },
          item: [],
        },
      ],
    },
  };

  const once = applyTVLaunchTheme(styles);
  const twice = applyTVLaunchTheme(once);

  const launchStyles = (twice.resources.style ?? []).filter(
    (style) => style.$.name === TV_LAUNCH_THEME_NAME,
  );
  expect(launchStyles).toHaveLength(1);
  expect(launchStyles[0].$.parent).toBe("AppTheme");
  expect(launchStyles[0].item).toEqual([
    {
      $: { name: "android:windowBackground" },
      _: "@drawable/tv_launch_background",
    },
  ]);
});

test("switches MainActivity to Theme.App.TVLaunch in AndroidManifest", () => {
  const manifest = {
    manifest: {
      application: [
        {
          activity: [
            {
              $: {
                "android:name": ".MainActivity",
                "android:theme": "@style/Theme.App.SplashScreen",
              },
            },
          ],
        },
      ],
    },
  };

  applyMainActivityTVTheme(manifest as never);

  expect(manifest.manifest.application[0].activity[0].$["android:theme"]).toBe(
    `@style/${TV_LAUNCH_THEME_NAME}`,
  );
});
