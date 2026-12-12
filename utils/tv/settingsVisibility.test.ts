import { Platform } from "react-native";
import { shouldShowMpvVoDriverSetting } from "./settingsVisibility";

const originalOS = Platform.OS;

const setPlatformOS = (os: typeof Platform.OS) => {
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });
};

describe("shouldShowMpvVoDriverSetting", () => {
  afterEach(() => {
    setPlatformOS(originalOS);
  });

  it("returns true on Android when MPV is active", () => {
    setPlatformOS("android");
    expect(shouldShowMpvVoDriverSetting(true)).toBe(true);
  });

  it("returns false on iOS/tvOS when MPV is active", () => {
    setPlatformOS("ios");
    expect(shouldShowMpvVoDriverSetting(true)).toBe(false);
  });

  it("returns false on Android when ExoPlayer is active", () => {
    setPlatformOS("android");
    expect(shouldShowMpvVoDriverSetting(false)).toBe(false);
  });

  it("returns false on iOS/tvOS when ExoPlayer is active", () => {
    setPlatformOS("ios");
    expect(shouldShowMpvVoDriverSetting(false)).toBe(false);
  });
});
