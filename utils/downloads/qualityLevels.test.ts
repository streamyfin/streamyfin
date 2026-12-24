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
  test("goes from the heaviest level to the lightest, in height and bitrate", () => {
    expect(
      DOWNLOAD_QUALITY_LEVELS.map(({ maxHeight, bitrate }) => [
        maxHeight,
        bitrate,
      ]),
    ).toEqual([
      [1080, 8_000_000],
      [720, 4_000_000],
      [480, 2_000_000],
      [360, 1_000_000],
      [240, 500_000],
      [144, 250_000],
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
