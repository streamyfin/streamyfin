import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client";
import { render, screen } from "@testing-library/react-native";
import type { TechnicalInfo } from "@/modules/mpv-player";
import { TechnicalInfoOverlay } from "./TechnicalInfoOverlay";

jest.mock("react-native-reanimated", () => {
  const { View } = jest.requireActual("react-native");
  return {
    ...jest.requireActual("@/test-utils/reanimated").reanimatedModule,
    __esModule: true,
    default: { View },
    Easing: { out: () => undefined, quad: undefined },
    useAnimatedStyle: (style: () => object) => style(),
    withTiming: (value: number) => value,
  };
});
jest.mock("@/hooks/useControlsSafeAreaInsets", () => ({
  useControlsSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ body: 20, callout: 18 }),
}));
// The transcode progress is polled from the server through the provider tree,
// and has its own spec in hooks/useTranscodingProgress.test.tsx.
jest.mock("@/hooks/useTranscodingProgress", () => ({
  useTranscodingProgress: () => null,
}));

const sourceWith = (
  frameRates: { ReferenceFrameRate?: number; AverageFrameRate?: number } = {},
): MediaSourceInfo => ({
  MediaStreams: [{ Type: "Video", ...frameRates }],
});

const renderOverlay = (
  info: TechnicalInfo,
  mediaSource: MediaSourceInfo,
  playMethod: "DirectPlay" | "DirectStream" | "Transcode" = "DirectPlay",
) =>
  render(
    <TechnicalInfoOverlay
      showControls
      visible
      getTechnicalInfo={async () => info}
      mediaSource={mediaSource}
      playMethod={playMethod}
    />,
  );

/** The "Video: <codec> @ <rate> fps" line, as the user reads it. */
const videoLine = async () => {
  const line = await screen.findByText(/player\.technical_info\.video/);
  return [line.props.children].flat(Number.POSITIVE_INFINITY).join("");
};

describe("TechnicalInfoOverlay frame rate", () => {
  test("shows the frame rate the player reports", async () => {
    await renderOverlay(
      { videoCodec: "hevc", fps: 25 },
      sourceWith({ ReferenceFrameRate: 23.976 }),
    );

    expect(await videoLine()).toContain("@ 25 fps");
  });

  // ExoPlayer leaves fps out when the container does not carry one; the line
  // used to drop the frame rate altogether.
  test("falls back to the server's reference frame rate when the player reports none", async () => {
    await renderOverlay(
      { videoCodec: "hevc" },
      sourceWith({ ReferenceFrameRate: 23.976, AverageFrameRate: 1000 }),
    );

    expect(await videoLine()).toContain("@ 23.976 fps");
  });

  test("falls back to the average frame rate on a server without a reference rate", async () => {
    await renderOverlay(
      { videoCodec: "hevc" },
      sourceWith({ AverageFrameRate: 50 }),
    );

    expect(await videoLine()).toContain("@ 50 fps");
  });

  // The media source describes the file on the server. A transcode may run
  // at another frame rate (a cap, deinterlacing), so the file's rate next to
  // the transcoded codec would be a guess presented as a measurement.
  test("does not show the source file's frame rate for a transcode", async () => {
    await renderOverlay(
      { videoCodec: "h264" },
      sourceWith({ ReferenceFrameRate: 50 }),
      "Transcode",
    );

    expect(await videoLine()).not.toContain("fps");
  });

  test("still shows the player's frame rate for a transcode", async () => {
    await renderOverlay(
      { videoCodec: "h264", fps: 25 },
      sourceWith({ ReferenceFrameRate: 50 }),
      "Transcode",
    );

    expect(await videoLine()).toContain("@ 25 fps");
  });

  test("leaves the frame rate out when nobody knows it", async () => {
    await renderOverlay({ videoCodec: "hevc" }, sourceWith());

    expect(await videoLine()).not.toContain("fps");
  });
});

// The identity `t` of the specs answers the key.
test("names what it lists in the user's language", async () => {
  await renderOverlay(
    {
      colorSpace: "bt709",
      videoCodecs: "hvc1",
      decoderName: "c2.hevc",
      estimatedVfFps: 23.98,
      audioCodec: "aac",
      audioChannels: 2,
    },
    sourceWith({}),
  );

  for (const line of ["color", "codec_tag", "decoder", "output_fps"]) {
    expect(screen.getByText(`player.technical_info.${line}`)).toBeTruthy();
  }
  expect(screen.getByText(/player\.technical_info\.stereo/)).toBeTruthy();
});

describe("TechnicalInfoOverlay under Auto", () => {
  const renderWith = (autoQuality?: string) =>
    render(
      <TechnicalInfoOverlay
        showControls
        visible
        getTechnicalInfo={async () => ({ videoCodec: "h264" })}
        playMethod='Transcode'
        transcodeReasons={["ContainerBitrateExceedsLimit"]}
        autoQuality={autoQuality}
      />,
    );

  test("says what Auto asked the server for", async () => {
    await renderWith("Auto, transcoded to fit 4 Mb/s");

    expect(
      await screen.findByText("Auto, transcoded to fit 4 Mb/s"),
    ).toBeTruthy();
  });

  test("shows no line for a quality the user picked", async () => {
    await renderWith();

    await videoLine();
    expect(screen.queryByText(/Auto/)).toBeNull();
  });
});
