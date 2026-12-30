import { cleanup, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { clearMmkv } from "@/test-utils/mmkv";
import { requireOnPlatform, stubReactNative } from "@/test-utils/reactNative";
import { storage } from "@/utils/mmkv";
import { SETTINGS_KEY } from "@/utils/storedSettings";

// What settings.ts resolves away from Android TV, which settings.test.ts covers.

jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));

type SettingsModule = typeof import("./settings");

const PLATFORMS = [
  ["an iPhone", { OS: "ios", isTV: false }],
  ["an Android phone", { OS: "android", isTV: false }],
  ["an Apple TV", { OS: "ios", isTV: true }],
] as const;

describe.each(PLATFORMS)("videoEngineAndroidTV on %s", (_device, platform) => {
  const { getActivePlayerType, getActiveVideoPlayer, VideoPlayer } =
    requireOnPlatform(platform, () => require("./settings") as SettingsModule);

  test("changes neither the engine nor what renders", () => {
    for (const videoPlayer of [
      undefined,
      VideoPlayer.MPV,
      VideoPlayer.ExoPlayer,
      VideoPlayer.Native,
    ]) {
      const without = { videoPlayer };
      for (const videoEngineAndroidTV of ["mpv", "exoplayer"] as const) {
        const s = { videoPlayer, videoEngineAndroidTV };
        expect(getActivePlayerType(s)).toBe("mpv");
        expect(getActiveVideoPlayer(s)).toBe(getActiveVideoPlayer(without));
      }
    }
  });
});

describe("the stored videoPlayer of a phone", () => {
  // Read when settings.ts loads, so set before.
  stubReactNative({ OS: "ios", isTV: false });
  const { getActiveVideoPlayer, settingsAtom, useSettings, VideoPlayer } =
    require("./settings") as SettingsModule;
  const store = getDefaultStore();

  afterEach(async () => {
    await cleanup();
    store.set(settingsAtom, null);
  });

  // There it is the choice between the native and the classic player.
  test("stays where it is", async () => {
    clearMmkv();
    store.set(settingsAtom, null);
    storage.set(SETTINGS_KEY, JSON.stringify({ videoPlayer: VideoPlayer.MPV }));

    const { result } = await renderHook(() => useSettings());

    expect(getActiveVideoPlayer(result.current.settings)).toBe(VideoPlayer.MPV);
    expect(JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}")).toEqual({
      videoPlayer: VideoPlayer.MPV,
    });
  });
});
