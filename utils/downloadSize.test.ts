import {
  estimateDownloadActivitySize,
  estimateTranscodeSize,
  expectedDownloadSize,
  isTruncatedDownload,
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

describe("expectedDownloadSize", () => {
  test("uses the source's real size for a direct download", () => {
    expect(
      expectedDownloadSize(
        { Size: 123_456_789, Bitrate: 4_000_000 },
        2_000_000,
        HOUR,
      ),
    ).toEqual({ bytes: 123_456_789, exact: true });
  });

  test("a download transcoded below the source bitrate expects the estimate, not the source size", () => {
    expect(
      expectedDownloadSize(
        {
          Size: 10_000_000_000,
          Bitrate: 15_000_000,
          TranscodingUrl: "/Videos/item/stream.mp4",
        },
        2_000_000,
        HOUR,
      ),
    ).toEqual({ bytes: sizeAt(2_000_000), exact: false });
  });

  test("estimates a transcoded download from bitrate and runtime", () => {
    const transcoded = {
      Bitrate: 15_000_000,
      TranscodingUrl: "/Videos/item/stream.mp4",
    };
    expect(expectedDownloadSize(transcoded, undefined, HOUR)).toEqual({
      bytes: sizeAt(15_000_000),
      exact: false,
    });
    expect(expectedDownloadSize(transcoded, 4_000_000, HOUR)).toEqual({
      bytes: sizeAt(4_000_000),
      exact: false,
    });
  });

  test("gives up without a size, bitrate or duration to judge by", () => {
    expect(expectedDownloadSize({}, undefined, HOUR)).toBeUndefined();
    expect(
      expectedDownloadSize({ Bitrate: 4_000_000 }, undefined, undefined),
    ).toBeUndefined();
  });

  // An item can reach the download path with an ID but no RunTimeTicks, so a
  // transcode can have no estimate at all. Its output size is governed by the
  // encode bitrate, never by the source's Size: a complete 20 MB transcode of
  // a 100 MB source must stand, not be deleted as truncated.
  test("a transcoded download without runtime is not judged against the source size", () => {
    const expected = expectedDownloadSize(
      {
        Size: 100_000_000,
        Bitrate: 15_000_000,
        TranscodingUrl: "/Videos/item/stream.mp4",
      },
      2_000_000,
      undefined,
    );
    expect(expected).toBeUndefined();
    expect(isTruncatedDownload(20_000_000, expected)).toBe(false);
  });

  test("a direct download without runtime still expects the source size", () => {
    const expected = expectedDownloadSize(
      { Size: 100_000_000, Bitrate: 15_000_000 },
      2_000_000,
      undefined,
    );
    expect(expected).toEqual({ bytes: 100_000_000, exact: true });
    expect(isTruncatedDownload(20_000_000, expected)).toBe(true);
  });

  test("a transcoded download with runtime still expects the transcode estimate", () => {
    expect(
      expectedDownloadSize(
        {
          Size: 10_000_000_000,
          Bitrate: 15_000_000,
          TranscodingUrl: "/Videos/item/stream.mp4",
        },
        2_000_000,
        HOUR,
      ),
    ).toEqual({ bytes: sizeAt(2_000_000), exact: false });
  });

  // The source Size describes the file being encoded, not the output. Even
  // when it is below the estimate it is no bound on the transcode, so it
  // must not become the expectation.
  test("a transcoded download expects the estimate even when the source size is smaller", () => {
    expect(
      expectedDownloadSize(
        {
          Size: 1_000_000,
          Bitrate: 15_000_000,
          TranscodingUrl: "/Videos/item/stream.mp4",
        },
        2_000_000,
        HOUR,
      ),
    ).toEqual({ bytes: sizeAt(2_000_000), exact: false });
  });

  // A direct download is the source file itself. With no Size there is
  // nothing exact to judge it by, and a bitrate estimate is only a cap, so
  // it is not used as a fallback.
  test("a direct download without a size has no expectation, even with a bitrate and runtime", () => {
    expect(
      expectedDownloadSize({ Bitrate: 4_000_000 }, 2_000_000, HOUR),
    ).toBeUndefined();
  });

  // A direct download's Size wins over a lower estimate, and being exact it
  // is judged at half: a file at 40% of the Size ended early.
  test("a direct download expects its size over a lower estimate, and a file at 40% is truncated", () => {
    const expected = expectedDownloadSize(
      { Size: 1_000_000_000, Bitrate: 100_000 },
      50_000,
      HOUR,
    );
    expect(expected).toEqual({ bytes: 1_000_000_000, exact: true });
    expect(isTruncatedDownload(400_000_000, expected)).toBe(true);
  });

  // The estimate for a CRF encode (Jellyfin's libx264/libx265 pair a
  // -maxrate cap with -crf, and set no average bitrate) is a cap, not the
  // size a complete transcode lands at: simple content completes far below
  // it, so a complete file at a quarter of the estimate must stand, while a
  // header-only early end (orders of magnitude below) is still truncated.
  test("a complete transcode far below its estimate is not truncated, a header-only one is", () => {
    const expected = expectedDownloadSize(
      {
        Size: 10_000_000_000,
        Bitrate: 15_000_000,
        TranscodingUrl: "/Videos/item/stream.mp4",
      },
      2_000_000,
      HOUR,
    );
    expect(expected).toEqual({ bytes: sizeAt(2_000_000), exact: false });
    expect(isTruncatedDownload(sizeAt(2_000_000) / 4, expected)).toBe(false);
    expect(isTruncatedDownload(2048, expected)).toBe(true);
    expect(isTruncatedDownload(sizeAt(2_000_000) / 20, expected)).toBe(true);
  });
});

describe("isTruncatedDownload", () => {
  const exact = { bytes: 1_000_000_000, exact: true };
  const estimate = { bytes: 1_000_000_000, exact: false };

  test("a header-only file against an exact expectation is truncated", () => {
    expect(isTruncatedDownload(2048, exact)).toBe(true);
    expect(isTruncatedDownload(499_000_000, exact)).toBe(true);
  });

  test("a file at or above half an exact expectation stands", () => {
    expect(isTruncatedDownload(500_000_000, exact)).toBe(false);
    expect(isTruncatedDownload(1_100_000_000, exact)).toBe(false);
  });

  test("an estimate is judged far more leniently than an exact size", () => {
    expect(isTruncatedDownload(200_000_000, estimate)).toBe(false);
    expect(isTruncatedDownload(50_000_000, estimate)).toBe(true);
    expect(isTruncatedDownload(2048, estimate)).toBe(true);
  });

  // The boundary is strict: exactly a tenth of an estimate is a complete
  // file's plausible floor, one byte less is the early end.
  test("an estimate's boundary is a tenth", () => {
    expect(isTruncatedDownload(100_000_000, estimate)).toBe(false);
    expect(isTruncatedDownload(99_999_999, estimate)).toBe(true);
  });

  test("without an expectation there is nothing to judge by", () => {
    expect(isTruncatedDownload(0, undefined)).toBe(false);
    expect(isTruncatedDownload(2048, { bytes: 0, exact: true })).toBe(false);
  });
});
