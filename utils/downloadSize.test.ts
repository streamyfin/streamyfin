import "@/augmentations";
import {
  downloadSizeLabel,
  estimateDownloadActivitySize,
  estimateTranscodeSize,
  exceedsBitrate,
  readableDownloadSize,
  sizeOfDownload,
  sizeOfDownloads,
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

describe("sizeOfDownload", () => {
  const item = { RunTimeTicks: HOUR };
  const file = { Size: 9_000_000_000, Bitrate: 20_000_000, RunTimeTicks: HOUR };
  const exact = { bytes: 9_000_000_000, isEstimate: false };

  test("an original weighs what the server says, with nothing on top", () => {
    expect(sizeOfDownload(item, file, {})).toEqual(exact);
  });

  test("a lower quality is an estimate with the 10% on top", () => {
    expect(sizeOfDownload(item, file, { maxBitrate: 4_000_000 })).toEqual({
      bytes: sizeAt(4_000_000),
      isEstimate: true,
    });
  });

  test("a quality at or above the file's own bitrate sends the file", () => {
    for (const maxBitrate of [20_000_000, 40_000_000]) {
      expect(sizeOfDownload(item, file, { maxBitrate })).toEqual(exact);
    }
  });

  test("what the server said goes over the bitrates", () => {
    expect(sizeOfDownload(item, file, { isTranscoded: true })).toEqual({
      bytes: sizeAt(20_000_000),
      isEstimate: true,
    });
    expect(
      sizeOfDownload(item, file, {
        maxBitrate: 4_000_000,
        isTranscoded: false,
      }),
    ).toEqual(exact);
  });

  test("an original without a size is estimated from its bitrate", () => {
    expect(sizeOfDownload(item, { Bitrate: 2_000_000 }, {})).toEqual({
      bytes: sizeAt(2_000_000),
      isEstimate: true,
    });
  });

  test("a quality says nothing of a file that comes down as it is", () => {
    expect(
      sizeOfDownload(
        item,
        { Bitrate: 20_000_000 },
        { maxBitrate: 4_000_000, isTranscoded: false },
      ),
    ).toEqual({ bytes: sizeAt(20_000_000), isEstimate: true });
  });

  test("the version's own length goes over the item's", () => {
    const twice = { ...file, RunTimeTicks: 2 * HOUR };
    expect(sizeOfDownload(item, twice, { maxBitrate: 4_000_000 })?.bytes).toBe(
      2 * sizeAt(4_000_000),
    );
  });

  test("is not known without a size and a length, or without a file", () => {
    expect(sizeOfDownload({}, { Bitrate: 2_000_000 }, {})).toBeUndefined();
    expect(
      sizeOfDownload({}, { Size: 1, Bitrate: 9_000_000 }, { maxBitrate: 1 }),
    ).toBeUndefined();
    expect(sizeOfDownload(item, undefined, {})).toBeUndefined();
  });
});

describe("sizeOfDownloads", () => {
  test("adds them up, an estimate as soon as one of them is", () => {
    const exact = { bytes: 5, isEstimate: false };
    expect(sizeOfDownloads([exact, exact])).toEqual({
      bytes: 10,
      isEstimate: false,
    });
    expect(sizeOfDownloads([exact, { bytes: 7, isEstimate: true }])).toEqual({
      bytes: 12,
      isEstimate: true,
    });
  });

  // A sum with a gap in it would promise less than what comes down.
  test("is not known when one of them is not", () => {
    expect(
      sizeOfDownloads([{ bytes: 5, isEstimate: false }, undefined]),
    ).toBeUndefined();
    expect(sizeOfDownloads([])).toBeUndefined();
  });
});

test("a file of unknown bitrate is taken for heavier than the quality", () => {
  expect(exceedsBitrate({}, 4_000_000)).toBe(true);
  expect(exceedsBitrate({ Bitrate: 4_000_000 }, 4_000_000)).toBe(false);
  expect(exceedsBitrate({ Bitrate: 5_000_000 }, undefined)).toBe(false);
});

test("sizes are written in few digits, an estimate with its sign, on one line", () => {
  expect(
    [1_125_000_000, 22_050_000_000, 598_400_000_000, 0].map(
      readableDownloadSize,
    ),
  ).toEqual(["1.1 GB", "22.1 GB", "598 GB", "0 Bytes"]);
  const t = ((key: string, { size }: { size: string }) =>
    `${key} ${size}`) as never;
  expect(downloadSizeLabel(t, { bytes: 1e9, isEstimate: false })).toBe(
    "1\u00a0GB",
  );
  expect(downloadSizeLabel(t, { bytes: 1e9, isEstimate: true })).toBe(
    "item_card.download.about_size\u00a01\u00a0GB",
  );
});
