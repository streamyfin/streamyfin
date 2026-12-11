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
    ).toBe(123_456_789);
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
    ).toBe(sizeAt(2_000_000));
  });

  test("estimates a transcoded download from bitrate and runtime", () => {
    const transcoded = {
      Bitrate: 15_000_000,
      TranscodingUrl: "/Videos/item/stream.mp4",
    };
    expect(expectedDownloadSize(transcoded, undefined, HOUR)).toBe(
      sizeAt(15_000_000),
    );
    expect(expectedDownloadSize(transcoded, 4_000_000, HOUR)).toBe(
      sizeAt(4_000_000),
    );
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
    expect(expected).toBe(100_000_000);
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
    ).toBe(sizeAt(2_000_000));
  });
});

describe("isTruncatedDownload", () => {
  test("a header-only file against a full-length expectation is truncated", () => {
    expect(isTruncatedDownload(2048, 1_000_000_000)).toBe(true);
    expect(isTruncatedDownload(499_000_000, 1_000_000_000)).toBe(true);
  });

  test("a file at or above half the expected size stands", () => {
    expect(isTruncatedDownload(500_000_000, 1_000_000_000)).toBe(false);
    expect(isTruncatedDownload(1_100_000_000, 1_000_000_000)).toBe(false);
  });

  test("without an expectation there is nothing to judge by", () => {
    expect(isTruncatedDownload(0, undefined)).toBe(false);
    expect(isTruncatedDownload(2048, 0)).toBe(false);
  });
});
