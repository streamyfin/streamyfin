import { type ConfigPlugin, withAndroidManifest } from "expo/config-plugins";

interface ManifestFeature {
  $: Record<string, string>;
}

interface ManifestLike {
  manifest: { "uses-feature"?: ManifestFeature[] };
}

/**
 * Hardware the app's permissions and activities imply and a TV can lack.
 * https://developer.android.com/training/tv/get-started/hardware
 */
export const OPTIONAL_TV_HARDWARE = [
  "android.hardware.camera",
  "android.hardware.camera.autofocus",
  "android.hardware.location",
  "android.hardware.location.gps",
  "android.hardware.location.network",
  "android.hardware.microphone",
  "android.hardware.screen.portrait",
  "android.hardware.wifi",
] as const;

/**
 * Declares that hardware as not required. A permission such as CAMERA, which
 * libraries merge in, counts as requiring its hardware unless the manifest says
 * otherwise, and Google Play then hides the app from every TV without it.
 */
export const makeTVHardwareOptional = (manifest: ManifestLike): void => {
  const optional = new Set<string>(OPTIONAL_TV_HARDWARE);
  const others = (manifest.manifest["uses-feature"] ?? []).filter(
    (feature) => !optional.has(feature.$["android:name"]),
  );
  manifest.manifest["uses-feature"] = [
    ...others,
    ...OPTIONAL_TV_HARDWARE.map((name) => ({
      $: { "android:name": name, "android:required": "false" },
    })),
  ];
};

const withAndroidTVHardwareFeatures: ConfigPlugin = (config) =>
  withAndroidManifest(config, (mod) => {
    makeTVHardwareOptional(mod.modResults as unknown as ManifestLike);
    return mod;
  });

export default withAndroidTVHardwareFeatures;
