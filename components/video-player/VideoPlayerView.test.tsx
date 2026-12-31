import { render, screen } from "@testing-library/react-native";
import { requireOnPlatform } from "@/test-utils/reactNative";
// Its type only: an import at load would keep this platform's settings module
// for the isolated ones below.
import type { VideoPlayer } from "@/utils/atoms/settings";

// Both views are native. What the route hands them is what is under test.
jest.mock("@/modules", () => ({
  MpvPlayerView: jest.requireActual("react-native").View,
}));
jest.mock("@/modules/exoplayer-player", () => ({
  ExoPlayerView: jest.requireActual("react-native").View,
}));
const mockSettings = { videoPlayer: undefined as number | undefined };
jest.mock("@/utils/atoms/settings", () => ({
  ...jest.requireActual("@/utils/atoms/settings"),
  useSettings: () => ({ settings: mockSettings }),
}));

const renderOn = async (
  platform: Parameters<typeof requireOnPlatform>[0],
  engine: keyof typeof VideoPlayer,
) => {
  const Player = requireOnPlatform(platform, () => {
    const settings = require("@/utils/atoms/settings");
    mockSettings.videoPlayer = settings.VideoPlayer[engine];
    return require("./VideoPlayerView").VideoPlayerView;
  });
  await render(<Player />);
};

const AndroidTV = { OS: "android", isTV: true } as const;

// The end-to-end bench reads on screen which engine plays.
describe("the view names the engine it plays with", () => {
  test("MPV", async () => {
    await renderOn(AndroidTV, "MPV");
    expect(screen.getByTestId("player-view-mpv")).toBeTruthy();
    expect(screen.queryByTestId("player-view-exoplayer")).toBeNull();
  });

  test("ExoPlayer", async () => {
    await renderOn(AndroidTV, "ExoPlayer");
    expect(screen.getByTestId("player-view-exoplayer")).toBeTruthy();
    expect(screen.queryByTestId("player-view-mpv")).toBeNull();
  });

  // ExoPlayer ships for Android TV only: the choice kept from a TV plays with
  // MPV on a phone, and the name has to say so.
  test("MPV on a phone whose stored choice is ExoPlayer", async () => {
    await renderOn({ OS: "android" }, "ExoPlayer");
    expect(screen.getByTestId("player-view-mpv")).toBeTruthy();
  });
});
