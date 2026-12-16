/**
 * Repacks an iOS IPA with this commit's JS, signed with the files that
 * fetch-ios-credentials.ts wrote.
 *
 * The repack-app API lets us preserve or supply the app's entitlements.
 * Signing with the unmodified profile would add its wildcard keychain group
 * and the Top Shelf app group. A keychain group that changes can hide what
 * the app stored in the keychain.
 *
 * The merged or explicit entitlements reach the app binary only. zsign-wasm
 * signs the download activity extension with its own profile's entitlements,
 * including a wildcard keychain group. The extension does not use the keychain
 * (checked in #2430).
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { repackAppIosAsync } from "@expo/repack-app";
import plist from "simple-plist";
import {
  APP_GROUPS,
  assertAppGroupsAuthorized,
  readProvisioningProfile,
  readSigningProfiles,
} from "./fetch-ios-credentials";

const HANDLED_CONFIG_ENTITLEMENTS = new Set([
  "aps-environment",
  "com.apple.developer.networking.wifi-info",
  APP_GROUPS,
]);

export function unsignedAppEntitlements(
  profile: Record<string, unknown>,
  config: Record<string, unknown>,
) {
  for (const key of Object.keys(config)) {
    if (!HANDLED_CONFIG_ENTITLEMENTS.has(key)) {
      throw new Error(
        `Review unsigned iOS signing for the Expo entitlement ${key}.`,
      );
    }
  }
  const groups = config[APP_GROUPS];
  if (!Array.isArray(groups) || groups.length === 0) {
    throw new Error(`Expo config must declare ${APP_GROUPS}.`);
  }
  assertAppGroupsAuthorized(profile, groups);
  // The profile supplies production APNs and the signing identity. Only app
  // groups come from the Expo config, which would otherwise select development APNs.
  const entitlements: Record<string, unknown> = {
    ...profile,
    [APP_GROUPS]: groups,
  };
  delete entitlements["keychain-access-groups"];
  return entitlements;
}

/** zsign signing with the existing app entitlements or an explicit plist. */
export const signingOptions = (
  signingDir: string,
  entitlementsPath?: string,
) => ({
  backend: "zsign" as const,
  certificatePath: path.join(signingDir, "identity.p12"),
  keyPassword: readFileSync(path.join(signingDir, "password"), "utf8"),
  provisioningProfile: readSigningProfiles(signingDir),
  ...(entitlementsPath ? { entitlementsPath } : { useAppEntitlements: true }),
});

/**
 * Usage: `bun scripts/ci/repack-signed-ios.ts <source ipa> <signing dir>
 * <output ipa> <working dir> [--unsigned-source]` from the project root.
 * Set NODE_ENV, EXPO_TV, and REPACK_IOS_BUILD_NUMBER for the repack.
 */
const main = async () => {
  const [sourceAppPath, signingDir, outputPath, workingDirectory, mode] =
    process.argv.slice(2);
  const projectRoot = process.cwd();
  let entitlementsPath: string | undefined;
  if (mode === "--unsigned-source") {
    const { getPrebuildConfigAsync } = await import("@expo/prebuild-config");
    const { compileModsAsync } = await import("expo/config-plugins");
    // Run the iOS half of `expo config --type introspect`. Android's trust
    // config plugin needs a generated android/ directory even in introspection.
    const { exp } = await getPrebuildConfigAsync(projectRoot, {
      platforms: ["ios"],
    });
    const { ios } = await compileModsAsync(exp, {
      projectRoot,
      introspect: true,
      platforms: ["ios"],
      assertMissingModProviders: false,
      ignoreExistingNativeFiles: true,
    });
    const profilePath =
      readSigningProfiles(signingDir)[ios?.bundleIdentifier ?? ""];
    if (!profilePath || !ios?.entitlements) {
      throw new Error(
        "The Expo app bundle needs a provisioning profile and iOS entitlements.",
      );
    }
    const profile = readProvisioningProfile(profilePath);
    entitlementsPath = path.join(signingDir, "entitlements.plist");
    writeFileSync(
      entitlementsPath,
      plist.stringify(
        unsignedAppEntitlements(profile.Entitlements, ios.entitlements),
      ),
    );
  }
  await repackAppIosAsync({
    platform: "ios",
    projectRoot,
    sourceAppPath,
    outputPath,
    workingDirectory,
    iosSigningOptions: signingOptions(signingDir, entitlementsPath),
  });
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
