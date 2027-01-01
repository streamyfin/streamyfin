import {
  makeTVHardwareOptional,
  OPTIONAL_TV_HARDWARE,
} from "./withAndroidTVHardwareFeatures";

// expo/config-plugins pulls in the xcode package, which Jest cannot parse;
// only the pure helper is under test here, the mod runs at prebuild.
jest.mock("expo/config-plugins", () => ({
  withAndroidManifest: (config: unknown) => config,
}));

const feature = (name: string, required: string) => ({
  $: { "android:name": name, "android:required": required },
});

const optionalHardware = OPTIONAL_TV_HARDWARE.map((name) =>
  feature(name, "false"),
);

test("declares the hardware a TV can lack as not required", () => {
  const manifest = { manifest: {} };

  makeTVHardwareOptional(manifest);

  expect(manifest).toEqual({ manifest: { "uses-feature": optionalHardware } });
});

test("overrides a required entry, keeps the others and is repeatable", () => {
  const leanback = feature("android.software.leanback", "true");
  const manifest = {
    manifest: {
      "uses-feature": [feature("android.hardware.camera", "true"), leanback],
    },
  };

  makeTVHardwareOptional(manifest);
  makeTVHardwareOptional(manifest);

  expect(manifest.manifest["uses-feature"]).toEqual([
    leanback,
    ...optionalHardware,
  ]);
});
