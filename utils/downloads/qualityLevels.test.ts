import { DOWNLOAD_QUALITY_LEVELS } from "@/constants/Downloads";
import { offeredQualityLevels } from "./qualityLevels";

const HOUR = 36_000_000_000;
const user = { Policy: { EnableVideoPlaybackTranscoding: true } as never };
const heights = (
  sources: Parameters<typeof offeredQualityLevels>[0],
  account: Parameters<typeof offeredQualityLevels>[1] = user,
) => offeredQualityLevels(sources, account).map((level) => level.maxHeight);

/** A one-hour original at this bitrate, with the size that goes with it. */
const hourAt = (Bitrate: number) => ({
  Bitrate,
  Size: (Bitrate / 8) * 3600,
  RunTimeTicks: HOUR,
});

const ALL = [1080, 720, 480, 360, 240, 144];

describe("DOWNLOAD_QUALITY_LEVELS", () => {
  test("goes from the heaviest level to the lightest, in picture and bitrate", () => {
    expect(
      DOWNLOAD_QUALITY_LEVELS.map(({ maxWidth, maxHeight, bitrate }) => [
        maxWidth,
        maxHeight,
        bitrate,
      ]),
    ).toEqual([
      [1920, 1080, 8_000_000],
      [1280, 720, 4_000_000],
      [854, 480, 2_000_000],
      [640, 360, 1_000_000],
      [426, 240, 500_000],
      [256, 144, 250_000],
    ]);
  });
});

describe("offeredQualityLevels", () => {
  test("offers every level under a heavy original", () => {
    expect(heights([hourAt(40_000_000)])).toEqual(ALL);
  });

  test("leaves out a level as heavy as the original, or heavier", () => {
    expect(heights([hourAt(4_000_000)])).toEqual([480, 360, 240, 144]);
    expect(heights([hourAt(3_000_000)])).toEqual([480, 360, 240, 144]);
  });

  test("offers nothing under an original lighter than every level", () => {
    expect(heights([hourAt(200_000)])).toEqual([]);
  });

  test("goes by the heaviest episode of a season", () => {
    expect(heights([hourAt(1_500_000), hourAt(6_000_000)])).toEqual([
      720, 480, 360, 240, 144,
    ]);
  });

  test("trusts the size over a bitrate that disagrees with it", () => {
    expect(heights([{ ...hourAt(3_000_000), Bitrate: 20_000_000 }])).toEqual([
      480, 360, 240, 144,
    ]);
  });

  test("goes by the bitrate without a size or a duration", () => {
    const expected = [480, 360, 240, 144];
    expect(heights([{ ...hourAt(3_000_000), Size: null }])).toEqual(expected);
    expect(heights([{ ...hourAt(3_000_000), RunTimeTicks: null }])).toEqual(
      expected,
    );
  });

  test("goes by the size without a bitrate", () => {
    expect(heights([{ ...hourAt(3_000_000), Bitrate: null }])).toEqual([
      480, 360, 240, 144,
    ]);
  });

  test("offers every level when nothing says how heavy the original is", () => {
    expect(heights([{}])).toEqual(ALL);
    expect(heights([{ Size: 1_000, Bitrate: 0, RunTimeTicks: 0 }])).toEqual(
      ALL,
    );
  });

  describe("with the picture of the original", () => {
    const pictured = (
      Width: number | null,
      Height: number | null,
      bitrate = 10_000_000,
    ) => ({
      ...hourAt(bitrate),
      MediaStreams: [
        { Type: "Audio" as const },
        { Type: "Video" as const, Width, Height },
      ],
    });
    const UP_TO_720 = [720, 480, 360, 240, 144];

    // It would come out in 720p under a 1080p name.
    test("leaves out a level taller than the original, lighter or not", () => {
      expect(heights([pictured(1280, 720)])).toEqual(UP_TO_720);
    });

    test("takes a wide film for the height its width goes with", () => {
      expect(heights([pictured(1920, 816)])).toEqual(ALL);
      expect(heights([pictured(3840, 1632)])).toEqual(ALL);
      expect(heights([pictured(1280, 536)])).toEqual(UP_TO_720);
    });

    test("takes a narrow film for its own height", () => {
      expect(heights([pictured(1440, 1080)])).toEqual(ALL);
    });

    test("does not drop a level over a few cropped pixels", () => {
      expect(heights([pictured(1916, 1036)])).toEqual(ALL);
    });

    // Held to 1080, a 1080x1920 picture is really 1080 tall.
    test("goes by the height of an upright video", () => {
      expect(heights([pictured(1080, 1920)])).toEqual(ALL);
      expect(heights([pictured(406, 720)])).toEqual(UP_TO_720);
    });

    test("goes by the weight alone without the dimensions", () => {
      expect(heights([pictured(null, null)])).toEqual(ALL);
      expect(heights([pictured(0, 0)])).toEqual(ALL);
      expect(heights([pictured(1280, null)])).toEqual(ALL);
      expect(heights([{ ...hourAt(10_000_000), MediaStreams: null }])).toEqual(
        ALL,
      );
    });

    test("needs one episode that is both as tall and heavier", () => {
      const tallAndLight = pictured(1920, 1080, 3_000_000);
      const shortAndHeavy = pictured(1280, 720);
      expect(heights([tallAndLight, shortAndHeavy])).toEqual(UP_TO_720);
      expect(heights([pictured(1920, 1080), shortAndHeavy])).toEqual(ALL);
    });
  });

  test("offers no level to an account that may not convert video", () => {
    const denied = {
      Policy: { EnableVideoPlaybackTranscoding: false } as never,
    };
    expect(heights([hourAt(40_000_000)], denied)).toEqual([]);
  });

  test("offers nothing when there is nothing to download", () => {
    expect(heights([])).toEqual([]);
  });
});
