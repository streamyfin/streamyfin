import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { isConstantRateMp3 } from "./constantRateMp3";

// A length read in the file's header is one of samples, of no particular number of bytes.
const mp3 = (
  BitRate: number | null | undefined,
  SampleRate: number | null | undefined = 44100,
  Codec = "mp3",
  Container = "mp3",
  RunTimeTicks: number | null = Math.trunc(
    (12_345_679 / (SampleRate || 44100)) * 1e7,
  ),
): MediaSourceInfo => ({
  Container,
  RunTimeTicks,
  MediaStreams: [
    { Type: "EmbeddedImage", Codec: "mjpeg" },
    { Type: "Audio", Codec, BitRate, SampleRate },
  ],
});

describe("an mp3 whose bit rate never changes", () => {
  it.each([
    [320_000, 44_100],
    [128_000, 48_000],
    [40_000, 32_000],
    [64_000, 22_050],
    [160_000, 24_000],
    [16_000, 11_025],
  ])("is told by a rate of the format: %d at %d Hz", (bitRate, sampleRate) => {
    expect(isConstantRateMp3(mp3(bitRate, sampleRate))).toBe(true);
  });

  it.each([
    ["an average", 191_754, 44_100],
    ["a rate of the other sample rates", 144_000, 44_100],
    ["a rate of the other sample rates", 320_000, 22_050],
    // What the server says of a variable mp3 with no header that starts with silence.
    ["the rate of silence", 32_000, 44_100],
    ["the rate of silence", 8_000, 16_000],
    ["no rate", null, 44_100],
    ["a rate of zero", 0, 44_100],
    ["no sample rate", 128_000, null],
  ])("is not told by %s: %p at %p Hz", (_, bitRate, sampleRate) => {
    expect(isConstantRateMp3(mp3(bitRate, sampleRate))).toBe(false);
  });

  // With no header, the server works the length out from the size and the rate of the first seconds, and nothing says
  // the rate stays the same after them. Sizes and lengths ffprobe gave.
  it.each([
    ["128 kb/s for 30 s, then variable", 128_000, 44_100, 464.122375],
    ["128 kb/s for 30 s, then 64", 128_000, 44_100, 615.066063],
    ["a length that is one of samples too", 128_000, 48_000, 60],
    ["no length", 128_000, 44_100, null],
  ])("is not told without a header: %s", (_, bitRate, sampleRate, seconds) => {
    const ticks = seconds === null ? null : Math.round(seconds * 1e7);
    expect(
      isConstantRateMp3(mp3(bitRate, sampleRate, "mp3", "mp3", ticks)),
    ).toBe(false);
  });

  // A byte lasts 25 µs at 320 kb/s and 62.5 µs at 128: a microsecond aside is the server's rounding, a sample is not.
  it.each([
    [320_000, 44_100, 3_000_000_000, false],
    [320_000, 44_100, 3_000_000_009, false],
    [320_000, 44_100, 3_000_000_020, true],
    [320_000, 44_100, 2_999_999_980, true],
    [128_000, 48_000, 3_000_000_000, false],
    [128_000, 48_000, 2_999_999_991, false],
    [128_000, 48_000, 3_000_000_208, true],
    [128_000, 48_000, 0, false],
  ])(
    "at %d b/s and %d Hz, a length of %d ticks: %p",
    (bitRate, sampleRate, ticks, told) => {
      expect(
        isConstantRateMp3(mp3(bitRate, sampleRate, "mp3", "mp3", ticks)),
      ).toBe(told);
    },
  );

  // At these sample rates a frame is a whole number of milliseconds and of bytes, so the length read in a header looks
  // like a guessed one: the file keeps the slow way.
  it.each([
    [128_000, 48_000, 1152, 1000],
    [128_000, 32_000, 1152, 1001],
    [64_000, 24_000, 576, 1001],
  ])(
    "is not told by whole frames: %d b/s at %d Hz, %d samples in each of %d",
    (bitRate, sampleRate, samples, frames) => {
      const ticks = Math.round(((samples * frames) / sampleRate) * 1e7);
      expect(
        isConstantRateMp3(mp3(bitRate, sampleRate, "mp3", "mp3", ticks)),
      ).toBe(false);
    },
  );

  it("is told by the length of a real book, cut to the tick by the server", () => {
    expect(
      isConstantRateMp3(mp3(64_000, 22_050, "mp3", "mp3", 11_531_765_989)),
    ).toBe(true);
  });

  it("is an mp3 in an mp3 file", () => {
    expect(isConstantRateMp3(mp3(256_000, 48_000, "mp2"))).toBe(false);
    expect(isConstantRateMp3(mp3(128_000, 44_100, "mp3", "m4a"))).toBe(false);
    expect(isConstantRateMp3({ Container: "mp3" })).toBe(false);
    expect(isConstantRateMp3(null)).toBe(false);
  });
});
