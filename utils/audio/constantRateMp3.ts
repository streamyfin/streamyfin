import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";

// The bit rates of MPEG layer 3, in kb/s: MPEG 1 from 32 kHz up, MPEG 2 and 2.5 below. The lowest of each, 32 and 8,
// is left out: it is what a server reads in a variable mp3 with no header that starts with silence.
const MPEG1_KBPS = [40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_KBPS = [16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MPEG1_MIN_SAMPLE_RATE = 32_000;

const TICKS_PER_SECOND = 10_000_000;
// The server's lengths are rounded to the microsecond, then cut to the tick.
const LENGTH_ERROR_SECONDS = 1e-6;

/**
 * Whether the length can be one worked out from the size and the bit rate: a whole number of bytes. That is all a
 * server has for an mp3 with no header, and its rate is then the one of the first seconds, whatever comes after them.
 * A length read in a header is one of samples or frames, and can be a whole number of bytes too, always so for whole
 * frames at 48, 32 or 24 kHz: that file only keeps the slow way, at the right place.
 */
const mayBeGuessed = (seconds: number, bitRate: number): boolean => {
  const bytesPerSecond = bitRate / 8;
  const bytes = seconds * bytesPerSecond;
  return (
    Math.abs(bytes - Math.round(bytes)) <= bytesPerSecond * LENGTH_ERROR_SECONDS
  );
};

/**
 * Whether a file is an mp3 whose bit rate never changes, so a time in it is a byte that can be computed. The server
 * does not say it, but gives the average of a variable one with a header, which is no rate of the format. False when in
 * doubt: in a variable mp3 the computed byte is minutes away on a long book.
 */
export const isConstantRateMp3 = (
  source: MediaSourceInfo | null | undefined,
): boolean => {
  const audio = source?.MediaStreams?.find((s) => s.Type === "Audio");
  if (source?.Container !== "mp3" || audio?.Codec !== "mp3") return false;
  if (!audio.BitRate || !audio.SampleRate || !source.RunTimeTicks) return false;
  const rates =
    audio.SampleRate >= MPEG1_MIN_SAMPLE_RATE ? MPEG1_KBPS : MPEG2_KBPS;
  return (
    rates.includes(audio.BitRate / 1000) &&
    !mayBeGuessed(source.RunTimeTicks / TICKS_PER_SECOND, audio.BitRate)
  );
};
