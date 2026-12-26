import {
  convertedDownloadSize,
  downloadSizeAt,
  estimateDownloadActivitySize,
  estimateTranscodeSize,
  originalDownloadSize,
  totalDownloadSize,
} from "./downloadSize";

// One hour, in ticks.
const HOUR = 36_000_000_000;
const sizeAt = (bitsPerSecond: number) =>
  Math.floor(((bitsPerSecond * 3600) / 8) * 1.1);

describe("estimateTranscodeSize", () => {
  test("uses the source bitrate when the quality is Max", () => {
    expect(estimateTranscodeSize(undefined, 15_000_000, HOUR)).toBe(
      sizeAt(15_000_000),
    );
  });

  test("uses the chosen bitrate when it is below the source", () => {
    expect(estimateTranscodeSize(4_000_000, 15_000_000, HOUR)).toBe(
      sizeAt(4_000_000),
    );
  });

  test("never estimates above the source bitrate", () => {
    expect(estimateTranscodeSize(8_000_000, 2_000_000, HOUR)).toBe(
      sizeAt(2_000_000),
    );
  });

  test("falls back to the chosen bitrate when the source has none", () => {
    expect(estimateTranscodeSize(4_000_000, undefined, HOUR)).toBe(
      sizeAt(4_000_000),
    );
  });

  test("gives up without any bitrate or duration", () => {
    expect(estimateTranscodeSize(undefined, undefined, HOUR)).toBeUndefined();
    expect(estimateTranscodeSize(4_000_000, 15_000_000, 0)).toBeUndefined();
  });
});

describe("download Live Activity totals", () => {
  test("direct downloads do not acquire an estimated completion total", () => {
    for (const TranscodingUrl of [undefined, null, ""]) {
      const source = { Bitrate: 4_000_000, TranscodingUrl };
      expect(
        estimateDownloadActivitySize(source, undefined, HOUR),
      ).toBeUndefined();
      expect(
        estimateDownloadActivitySize(source, 2_000_000, HOUR),
      ).toBeUndefined();
    }
  });

  test("transcoded downloads at Max still use the source bitrate", () => {
    expect(
      estimateDownloadActivitySize(
        { Bitrate: 4_000_000, TranscodingUrl: "/Videos/movie/stream.mp4" },
        undefined,
        HOUR,
      ),
    ).toBe(sizeAt(4_000_000));
  });

  test("transcoded downloads respect a lower chosen bitrate", () => {
    expect(
      estimateDownloadActivitySize(
        { Bitrate: 4_000_000, TranscodingUrl: "/Videos/movie/stream.mp4" },
        2_000_000,
        HOUR,
      ),
    ).toBe(sizeAt(2_000_000));
  });
});

describe("the size the download sheet announces", () => {
  const level = { maxWidth: 1280, maxHeight: 720, bitrate: 4_000_000 };
  // 4 Mb/s for an hour, without the margin the progress estimate adds.
  const AT_LEVEL = 1_800_000_000;
  const heavy = {
    Size: 9_000_000_000,
    Bitrate: 20_000_000,
    RunTimeTicks: HOUR,
  };
  const light = { Size: 700_000_000, Bitrate: 1_555_555, RunTimeTicks: HOUR };

  test("the original weighs exactly what the server says", () => {
    expect(originalDownloadSize(heavy)).toBe(9_000_000_000);
    expect(downloadSizeAt(heavy, undefined)).toBe(9_000_000_000);
  });

  test("an original without a size is not guessed from its bitrate", () => {
    for (const Size of [undefined, null, 0]) {
      expect(originalDownloadSize({ ...heavy, Size })).toBeUndefined();
      expect(downloadSizeAt({ ...heavy, Size }, undefined)).toBeUndefined();
    }
  });

  test("a conversion weighs its bitrate times the duration", () => {
    expect(convertedDownloadSize(heavy, level)).toBe(AT_LEVEL);
    expect(downloadSizeAt(heavy, level)).toBe(AT_LEVEL);
  });

  // A whole film converted by Jellyfin 13 and weighed on disk, 48 min at 8 Mb/s.
  test("a conversion is announced within 5% of a file weighed on disk", () => {
    const weighed = 2_834_506_287;
    const announced = convertedDownloadSize(
      { RunTimeTicks: 29_151_700_000 },
      { maxWidth: 1920, maxHeight: 1080, bitrate: 8_000_000 },
    );
    expect(announced).toBe(2_915_170_000);
    expect(Math.abs((announced ?? 0) / weighed - 1)).toBeLessThan(0.05);
  });

  test("a conversion without a duration has no size of its own", () => {
    for (const RunTimeTicks of [undefined, null, 0]) {
      expect(
        convertedDownloadSize({ ...heavy, RunTimeTicks }, level),
      ).toBeUndefined();
    }
  });

  test("an original lighter than the level is what counts", () => {
    expect(downloadSizeAt(light, level)).toBe(700_000_000);
  });

  test("at a level, the one size that is known stands", () => {
    expect(downloadSizeAt({ ...heavy, Size: null }, level)).toBe(AT_LEVEL);
    expect(downloadSizeAt({ ...heavy, RunTimeTicks: null }, level)).toBe(
      9_000_000_000,
    );
    expect(downloadSizeAt({ Bitrate: 20_000_000 }, level)).toBeUndefined();
  });

  test("a season adds up the lighter of the two, episode by episode", () => {
    expect(totalDownloadSize([heavy, light], level)).toBe(
      AT_LEVEL + 700_000_000,
    );
    expect(totalDownloadSize([heavy, light], undefined)).toBe(9_700_000_000);
  });

  test("a season with an episode of unknown size has no total", () => {
    expect(totalDownloadSize([heavy, {}], level)).toBeUndefined();
    expect(
      totalDownloadSize([heavy, { ...light, Size: null }], undefined),
    ).toBeUndefined();
  });

  test("nothing to download weighs nothing", () => {
    expect(totalDownloadSize([], level)).toBe(0);
  });
});
