import { shouldShowMpvVoDriverSetting } from "./settingsVisibility";

describe("shouldShowMpvVoDriverSetting", () => {
  it("returns true on Android when MPV is active", () => {
    expect(shouldShowMpvVoDriverSetting("android", true)).toBe(true);
  });

  it("returns false on iOS/tvOS when MPV is active", () => {
    expect(shouldShowMpvVoDriverSetting("ios", true)).toBe(false);
    expect(shouldShowMpvVoDriverSetting("tvos", true)).toBe(false);
  });

  it("returns false on Android when ExoPlayer is active", () => {
    expect(shouldShowMpvVoDriverSetting("android", false)).toBe(false);
  });

  it("returns false on iOS/tvOS when ExoPlayer is active", () => {
    expect(shouldShowMpvVoDriverSetting("ios", false)).toBe(false);
  });
});
