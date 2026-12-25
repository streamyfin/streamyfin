// Registers the tsx require hook so the TypeScript config plugins referenced
// from app.json ("./plugins/*.ts") can be loaded by Node during config evaluation.
import "tsx/cjs";
import { execFileSync } from "node:child_process";
import type { ConfigContext, ExpoConfig } from "expo/config";
import type { WithCastOptions } from "./plugins/withCast";

// Build metadata, injected into `extra.build` and read at runtime via
// expo-constants (see utils/version.ts). Sources in priority order:
// EAS cloud build → GitHub Actions → explicit EXPO_PUBLIC_* → local git → null.
const git = (args: string[]): string | null => {
  try {
    return execFileSync("git", args, { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return null;
  }
};

const buildMeta = {
  commit:
    (
      process.env.EAS_BUILD_GIT_COMMIT_HASH ||
      process.env.GITHUB_SHA ||
      process.env.EXPO_PUBLIC_GIT_COMMIT ||
      git(["rev-parse", "HEAD"]) ||
      ""
    ).slice(0, 7) || null,
  branch:
    process.env.EAS_BUILD_GIT_BRANCH ||
    process.env.GITHUB_HEAD_REF ||
    process.env.GITHUB_REF_NAME ||
    process.env.EXPO_PUBLIC_GIT_BRANCH ||
    git(["rev-parse", "--abbrev-ref", "HEAD"]) ||
    null,
  profile:
    process.env.EAS_BUILD_PROFILE ||
    process.env.EXPO_PUBLIC_BUILD_PROFILE ||
    null,
  // GitHub Actions run number (#2098) — lets anyone map a sideloaded CI build back
  // to its Actions run (artifacts + logs) without Expo access. Null outside CI.
  runNumber:
    process.env.GITHUB_RUN_NUMBER ||
    process.env.EXPO_PUBLIC_GIT_RUN_NUMBER ||
    null,
  builtAt: new Date().toISOString(),
};

// Streamyfin's two Cast receivers, stable and beta. The app names them here
// and nowhere else (a test holds the bench's default to the stable one): the
// plugin writes them at prebuild and the native module picks one at launch.
// A build follows defaultChannel until the user, or an administrator through
// the plugin, picks a channel in the settings. The default is stable because
// develop can reach the stores at any time, and the beta receiver is the less
// reviewed one. Unlike the default Google receiver, ours authenticates
// against the server and reports playback, so a cast shows up in the
// dashboard and in the user's watch history.
const CAST_RECEIVER: WithCastOptions = {
  stableAppId: "49156D1F",
  betaAppId: "9CB405C7",
  defaultChannel: "stable",
};

export default ({ config }: ConfigContext): ExpoConfig => {
  // The audio session replaces the old player in development and bench builds
  // only (services/audio/gate.ts); a store build refuses it, whatever lingers
  // in its environment, as the fake Cast receivers are refused.
  const profile =
    process.env.EAS_BUILD_PROFILE ||
    process.env.EXPO_PUBLIC_BUILD_PROFILE ||
    "";
  if (
    process.env.EXPO_PUBLIC_AUDIO_SESSION === "1" &&
    profile.startsWith("production")
  ) {
    throw new Error(
      `EXPO_PUBLIC_AUDIO_SESSION is set for the store profile '${profile}': the audio session never ships before the old player is removed`,
    );
  }

  if (process.env.EXPO_TV !== "1") {
    config.plugins?.push("expo-background-task");

    // The native module configures the Cast SDK itself; the plugin only
    // writes what the module reads at launch.
    config.plugins?.push(["./plugins/withCast.ts", CAST_RECEIVER]);

    // The native player shows the video alone on an external display (a
    // monitor, TV, dock or AR glasses) while the device keeps the controls.
    // The role covers iOS 26 and earlier; iOS 27 builds register a scene
    // accessory in the player instead.
    config.plugins?.push("./plugins/withExternalDisplayScene.ts");

    config.plugins?.push([
      "expo-camera",
      {
        cameraPermission:
          "Allow Streamyfin to access the camera to scan QR codes for TV login.",
      },
    ]);
  } else {
    // Android 14+ TV omits OS starting windows, so expo-splash-screen's
    // pre-draw gate freezes the launcher while Hermes boots. Paint a branded
    // windowBackground immediately and hand off to TVLaunchCover in JS.
    config.plugins?.push("./plugins/withAndroidTVLaunchBackground.ts");
  }

  // Sentry source-map/dSYM upload needs SENTRY_AUTH_TOKEN; without it the
  // injected build phases fail Release builds outright. Disable upload unless
  // the token is present (EAS secret / CI env), so it self-enables with it.
  for (const plugin of config.plugins ?? []) {
    if (Array.isArray(plugin) && plugin[0] === "@sentry/react-native/expo") {
      plugin[1] = {
        ...plugin[1],
        disableAutoUpload: !process.env.SENTRY_AUTH_TOKEN,
      };
    }
  }

  // Only override googleServicesFile if env var is set
  const androidConfig: { googleServicesFile?: string } = {};
  if (process.env.GOOGLE_SERVICES_JSON) {
    androidConfig.googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  }

  config.extra = { ...config.extra, build: buildMeta };

  // A repack (scripts/ci) passes the build number of the IPA it starts from:
  // repack-app writes the config's, or "1", into the app and its extensions,
  // and an EAS build's number would be lost.
  if (process.env.REPACK_IOS_BUILD_NUMBER) {
    config.ios = {
      ...config.ios,
      buildNumber: process.env.REPACK_IOS_BUILD_NUMBER,
    };
  }

  return {
    ...(Object.keys(androidConfig).length > 0 && { android: androidConfig }),
    ...config,
  } as ExpoConfig;
};
