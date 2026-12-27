import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { isConstantRateMp3 } from "./constantRateMp3";

const mp3 = (
  BitRate: number | null | undefined,
  SampleRate: number | null | undefined = 44100,
  Codec = "mp3",
  Container = "mp3",
): MediaSourceInfo => ({
  Container,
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

  it("is an mp3 in an mp3 file", () => {
    expect(isConstantRateMp3(mp3(256_000, 48_000, "mp2"))).toBe(false);
    expect(isConstantRateMp3(mp3(128_000, 44_100, "mp3", "m4a"))).toBe(false);
    expect(isConstantRateMp3({ Container: "mp3" })).toBe(false);
    expect(isConstantRateMp3(null)).toBe(false);
  });
});
