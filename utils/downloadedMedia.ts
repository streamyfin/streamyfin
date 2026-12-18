import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { File, type FileHandle, FileMode } from "expo-file-system";
import {
  DOWNLOAD_MEDIA_PROBE_DURATION_TOLERANCE_SECONDS,
  DOWNLOAD_MEDIA_PROBE_MAX_BOX_BYTES,
  DOWNLOAD_MEDIA_PROBE_MAX_BOXES,
  DOWNLOAD_TICKS_PER_SECOND,
} from "@/constants/Downloads";
import { logAndCaptureError } from "@/utils/log";
import { expectedDownloadSize, isTruncatedDownload } from "./downloadSize";

/**
 * What a finished download's own file says about whether it is all there.
 *
 * - `complete`: every structure the file declares is present and the media it
 *   carries reaches the item's runtime.
 * - `incomplete`: the file provably ends before the media does - a box cut in
 *   half, no movie header, no media at all, or a fragment timeline short of
 *   the runtime.
 * - `unknown`: nothing sound can be said (another container, a box too large
 *   to read, no timeline). The download is kept.
 */
export type DownloadedMediaVerdict = "complete" | "incomplete" | "unknown";

/** Random access to a file, so the probe reads only the bytes it needs. */
interface ByteReader {
  readonly size: number;
  /** Up to `length` bytes at `offset`; fewer only at the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

const BOX_HEADER_BYTES = 8;
const LARGE_BOX_HEADER_BYTES = 16;

function fourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

/**
 * A big-endian 64-bit integer, or undefined when it is past what a JS number
 * holds exactly. Every value read here (a box size, a decode time) is far
 * below that in a real file, so an oversized one is a malformed header.
 */
function uint64(bytes: Uint8Array, offset: number): number | undefined {
  const high = uint32(bytes, offset);
  const low = uint32(bytes, offset + 4);
  if (high > 0x1f_ff_ff) return undefined;
  return high * 0x1_00_00_00_00 + low;
}

interface Mp4Box {
  type: string;
  body: Uint8Array;
}

/**
 * The boxes directly inside `buffer`, in order. Stops at the first one that is
 * malformed or claims more bytes than the buffer holds, leaving what was read
 * before it to the caller.
 */
function* boxes(buffer: Uint8Array): Generator<Mp4Box> {
  let offset = 0;
  while (offset + BOX_HEADER_BYTES <= buffer.length) {
    let size = uint32(buffer, offset);
    const type = fourCC(buffer, offset + 4);
    let headerSize = BOX_HEADER_BYTES;
    if (size === 1) {
      if (offset + LARGE_BOX_HEADER_BYTES > buffer.length) return;
      const large = uint64(buffer, offset + BOX_HEADER_BYTES);
      if (large === undefined || large < LARGE_BOX_HEADER_BYTES) return;
      size = large;
      headerSize = LARGE_BOX_HEADER_BYTES;
    } else if (size === 0) {
      size = buffer.length - offset;
    }
    if (size < headerSize || offset + size > buffer.length) return;
    yield { type, body: buffer.subarray(offset + headerSize, offset + size) };
    offset += size;
  }
}

function childBox(buffer: Uint8Array, type: string): Uint8Array | undefined {
  for (const box of boxes(buffer)) {
    if (box.type === type) return box.body;
  }
  return undefined;
}

interface MoovInfo {
  trackTimescales: Map<number, number>;
  /** Longest track duration in seconds, if the movie header states one. */
  durationSeconds?: number;
  fragmented: boolean;
}

function readTrakTimescale(
  trak: Uint8Array,
):
  | { trackId: number; timescale: number; durationSeconds?: number }
  | undefined {
  const tkhd = childBox(trak, "tkhd");
  const mdia = childBox(trak, "mdia");
  const mdhd = mdia && childBox(mdia, "mdhd");
  if (!tkhd || !mdhd) return undefined;
  // Both are full boxes: version and flags, then 32-bit fields in v0, with
  // 64-bit creation and modification times in v1.
  const trackId = tkhd[0] === 1 ? uint32(tkhd, 20) : uint32(tkhd, 12);
  const timescale = mdhd[0] === 1 ? uint32(mdhd, 20) : uint32(mdhd, 12);
  const duration = mdhd[0] === 1 ? uint64(mdhd, 24) : uint32(mdhd, 16);
  if (timescale <= 0) return undefined;
  return {
    trackId,
    timescale,
    durationSeconds:
      duration !== undefined && duration > 0 ? duration / timescale : undefined,
  };
}

function readMoov(moov: Uint8Array): MoovInfo {
  const info: MoovInfo = { trackTimescales: new Map(), fragmented: false };
  for (const box of boxes(moov)) {
    if (box.type === "mvex") info.fragmented = true;
    if (box.type === "mvhd") {
      // Same layout as mdhd: timescale and duration at the same offsets.
      const timescale =
        box.body[0] === 1 ? uint32(box.body, 20) : uint32(box.body, 12);
      const duration =
        box.body[0] === 1 ? uint64(box.body, 24) : uint32(box.body, 16);
      if (timescale > 0 && duration !== undefined && duration > 0) {
        info.durationSeconds = duration / timescale;
      }
    }
    if (box.type === "trak") {
      const track = readTrakTimescale(box.body);
      if (!track) continue;
      info.trackTimescales.set(track.trackId, track.timescale);
      if (
        track.durationSeconds !== undefined &&
        (info.durationSeconds === undefined ||
          track.durationSeconds > info.durationSeconds)
      ) {
        info.durationSeconds = track.durationSeconds;
      }
    }
  }
  return info;
}

interface FragmentEnd {
  /** Decode time at the end of the last fragment seen, in track units. */
  decodeTime: number;
  /** Whether that end is exact (sample durations known) or only a lower bound. */
  exact: boolean;
}

function readTrunDuration(
  trun: Uint8Array,
  defaultSampleDuration: number | undefined,
): number | undefined {
  const flags = uint32(trun, 0) & 0xff_ff_ff;
  const sampleCount = uint32(trun, 4);
  let offset = 8;
  if (flags & 0x1) offset += 4; // data-offset
  if (flags & 0x4) offset += 4; // first-sample-flags
  const stride =
    (flags & 0x100 ? 4 : 0) +
    (flags & 0x200 ? 4 : 0) +
    (flags & 0x400 ? 4 : 0) +
    (flags & 0x800 ? 4 : 0);
  if (flags & 0x100) {
    if (offset + sampleCount * stride > trun.length) return undefined;
    let total = 0;
    for (let sample = 0; sample < sampleCount; sample++) {
      total += uint32(trun, offset + sample * stride);
      if (total > Number.MAX_SAFE_INTEGER) return undefined;
    }
    return total;
  }
  if (defaultSampleDuration !== undefined) {
    const total = defaultSampleDuration * sampleCount;
    return total > Number.MAX_SAFE_INTEGER ? undefined : total;
  }
  return undefined;
}

function readTraf(traf: Uint8Array, ends: Map<number, FragmentEnd>) {
  let trackId: number | undefined;
  let baseTime: number | undefined;
  let defaultSampleDuration: number | undefined;
  let totalDuration = 0;
  let durationsKnown = true;
  const truns: Uint8Array[] = [];

  for (const box of boxes(traf)) {
    if (box.type === "tfhd") {
      const flags = uint32(box.body, 0) & 0xff_ff_ff;
      trackId = uint32(box.body, 4);
      let offset = 8;
      if (flags & 0x1) offset += 8; // base-data-offset
      if (flags & 0x2) offset += 4; // sample-description-index
      if (flags & 0x8 && offset + 4 <= box.body.length) {
        defaultSampleDuration = uint32(box.body, offset);
      }
    } else if (box.type === "tfdt") {
      const width = box.body[0] === 1 ? 12 : 8;
      if (box.body.length >= width) {
        baseTime =
          box.body[0] === 1 ? uint64(box.body, 4) : uint32(box.body, 4);
      }
    } else if (box.type === "trun") {
      truns.push(box.body);
    }
  }
  if (trackId === undefined) return;

  for (const trun of truns) {
    const duration = readTrunDuration(trun, defaultSampleDuration);
    if (duration === undefined) {
      durationsKnown = false;
      break;
    }
    totalDuration += duration;
    if (totalDuration > Number.MAX_SAFE_INTEGER) {
      durationsKnown = false;
      break;
    }
  }

  const previous = ends.get(trackId);
  const base = baseTime ?? previous?.decodeTime ?? 0;
  const decodeTime = base + totalDuration;
  if (!Number.isSafeInteger(decodeTime)) {
    durationsKnown = false;
  }
  const exact =
    durationsKnown && (baseTime !== undefined || previous?.exact === true);
  // Keep the furthest point the media reached: a fragment whose time resets
  // (a discontinuity) must not lower it, and an exact end beats an inexact
  // one at the same point.
  if (
    previous === undefined ||
    decodeTime > previous.decodeTime ||
    (decodeTime === previous.decodeTime && exact)
  ) {
    ends.set(trackId, { decodeTime, exact });
  }
}

function readMoof(moof: Uint8Array, ends: Map<number, FragmentEnd>) {
  for (const box of boxes(moof)) {
    if (box.type === "traf") readTraf(box.body, ends);
  }
}

/** Seconds reached by each track's last fragment, exact or only a lower bound. */
function trackEnds(
  ends: Map<number, FragmentEnd>,
  timescales: Map<number, number>,
): { seconds: number; exact: boolean }[] {
  const result: { seconds: number; exact: boolean }[] = [];
  for (const [trackId, end] of ends) {
    const timescale = timescales.get(trackId);
    if (!timescale) continue;
    result.push({ seconds: end.decodeTime / timescale, exact: end.exact });
  }
  return result;
}

function runtimeSeconds(runTimeTicks?: number | null): number | undefined {
  if (!runTimeTicks || runTimeTicks <= 0) return undefined;
  return runTimeTicks / DOWNLOAD_TICKS_PER_SECOND;
}

function withinTolerance(endSeconds: number, runtime: number): boolean {
  return (
    endSeconds + DOWNLOAD_MEDIA_PROBE_DURATION_TOLERANCE_SECONDS >= runtime
  );
}

/**
 * Whether a downloaded MP4 holds all the media it declares.
 *
 * The file is walked box by box, seeking over the media payload, so only
 * headers and the small movie and fragment boxes are read:
 *
 * - A box that extends past the end of the file was cut in half: incomplete.
 * - No `moov`, no media payload, or a trailing `moof` with nothing after it:
 *   an MP4 that cannot play.
 * - A fragmented file (`mvex`, which is what a progressive transcode is) is
 *   judged by its last fragment's decode time against the runtime. That is
 *   what the file really contains, whatever the encoder's bitrate or CRF did,
 *   so it is the signal a size check cannot give. Without a runtime, or a
 *   readable timeline, it is unknown and the file is kept.
 * - A plain MP4 whose every box is present is complete.
 */
async function probeMp4(
  reader: ByteReader,
  runTimeTicks?: number | null,
): Promise<DownloadedMediaVerdict> {
  const size = reader.size;
  if (size <= 0) return "incomplete";
  const first = await reader.read(0, BOX_HEADER_BYTES);
  if (first.length < BOX_HEADER_BYTES || fourCC(first, 4) !== "ftyp") {
    // Not an MP4 this probe understands (an MPEG-TS transcode, an HLS
    // segment): say nothing rather than judge it.
    return "unknown";
  }

  const timescales = new Map<number, number>();
  const ends = new Map<number, FragmentEnd>();
  let moov: MoovInfo | undefined;
  let sawMediaPayload = false;
  let sawMoof = false;
  let lastBoxType: string | undefined;
  let openEndedMedia = false;

  let offset = 0;
  let boxCount = 0;
  while (offset < size) {
    // Each box is at least 8 bytes, so this only bounds a malformed file:
    // giving up keeps the download, a corrupt one must not stall a relaunch.
    if (boxCount++ >= DOWNLOAD_MEDIA_PROBE_MAX_BOXES) return "unknown";
    const header = await reader.read(offset, LARGE_BOX_HEADER_BYTES);
    if (header.length < BOX_HEADER_BYTES) {
      // A partial box header at the very end. The media can still be complete
      // (a cut index box), so leave it to the verdict below rather than
      // calling it truncated here.
      break;
    }
    const declared = uint32(header, 0);
    const type = fourCC(header, 4);
    let boxSize: number;
    let headerSize = BOX_HEADER_BYTES;
    if (declared === 1) {
      if (header.length < LARGE_BOX_HEADER_BYTES) break;
      const large = uint64(header, BOX_HEADER_BYTES);
      if (large === undefined || large < LARGE_BOX_HEADER_BYTES) {
        return "unknown"; // malformed, not evidence of an early end
      }
      boxSize = large;
      headerSize = LARGE_BOX_HEADER_BYTES;
    } else if (declared === 0) {
      boxSize = size - offset; // runs to the end of the file
    } else if (declared < BOX_HEADER_BYTES) {
      return "unknown"; // malformed
    } else {
      boxSize = declared;
    }
    if (boxSize > size - offset) {
      // The file ends inside this box: it was cut before the box was written.
      return "incomplete";
    }

    const bodyOffset = offset + headerSize;
    const bodySize = boxSize - headerSize;
    if (type === "moov") {
      if (bodySize > DOWNLOAD_MEDIA_PROBE_MAX_BOX_BYTES) return "unknown";
      const body = await reader.read(bodyOffset, bodySize);
      if (body.length < bodySize) return "incomplete";
      moov = readMoov(body);
      // A later moov describes the file that follows it: stale entries from
      // an earlier one would make tracks look accounted for.
      timescales.clear();
      for (const [trackId, timescale] of moov.trackTimescales) {
        timescales.set(trackId, timescale);
      }
    } else if (type === "moof") {
      sawMoof = true;
      if (bodySize > DOWNLOAD_MEDIA_PROBE_MAX_BOX_BYTES) return "unknown";
      const body = await reader.read(bodyOffset, bodySize);
      if (body.length < bodySize) return "incomplete";
      readMoof(body, ends);
    } else if (type === "mdat") {
      // A fragment header declares media; only a non-empty mdat carries it.
      if (bodySize > 0) sawMediaPayload = true;
      if (declared === 0) openEndedMedia = true;
    }
    lastBoxType = type;
    offset += boxSize;
  }

  // An MP4 needs its movie header to play, and something to play.
  if (!moov || !sawMediaPayload) return "incomplete";
  // A fragment header with no media after it: its mdat never arrived.
  if (lastBoxType === "moof") return "incomplete";

  const runtime = runtimeSeconds(runTimeTicks);
  const endsByTrack = trackEnds(ends, timescales);
  if (endsByTrack.length > 0) {
    if (runtime === undefined) return "unknown";
    // An inexact end is a lower bound: reaching the runtime proves the file is
    // complete even then. Falling short only proves it is not when every
    // track's end is exact - an unreadable duration may hide the rest.
    if (endsByTrack.some((end) => withinTolerance(end.seconds, runtime))) {
      return "complete";
    }
    // A fragment end that cannot be placed on the clock (no timescale) is
    // unknown too, so it must not be silently left out of the judgement.
    const everyTrackKnown =
      endsByTrack.every((end) => end.exact) &&
      endsByTrack.length === timescales.size &&
      endsByTrack.length === ends.size;
    return everyTrackKnown ? "incomplete" : "unknown";
  }

  // The last box runs to the end of the file without a declared size, so how
  // much of it was written cannot be checked - and a moov duration would only
  // state what was intended, not what arrived.
  if (openEndedMedia) return "unknown";

  if (moov.durationSeconds !== undefined) {
    if (runtime === undefined) return "unknown";
    if (withinTolerance(moov.durationSeconds, runtime)) return "complete";
    // A fragmented header's duration is a placeholder, not a measure of what
    // arrived: only the fragment timeline can condemn the file.
    if (!sawMoof) return "incomplete";
  }

  if (moov.fragmented || sawMoof) {
    // Fragments were declared: with none delivered there is no media, and
    // with some whose end could not be read nothing is established.
    return sawMoof ? "unknown" : "incomplete";
  }
  return "complete";
}

/**
 * Asks a finished download file whether it holds all its media, reading only
 * its headers and fragment boxes.
 *
 * Answers `unknown` when the file cannot be opened or read: that is no
 * evidence against it, and the download is kept.
 */
export async function probeDownloadedMedia(
  file: File,
  runTimeTicks?: number | null,
): Promise<DownloadedMediaVerdict> {
  let handle: FileHandle;
  try {
    handle = file.open(FileMode.ReadOnly);
  } catch (error) {
    logAndCaptureError("Opening a downloaded file to verify it failed", error);
    return "unknown";
  }
  try {
    // A size query that failed says nothing about the file: keep the
    // download rather than delete it as empty. An observed zero is no video.
    const size = handle.size;
    if (size === null || size === undefined) return "unknown";
    const reader: ByteReader = {
      size,
      read: async (offset, length) => {
        handle.offset = offset;
        return handle.readBytes(length);
      },
    };
    return await probeMp4(reader, runTimeTicks);
  } catch (error) {
    logAndCaptureError("Verifying a downloaded file failed", error);
    return "unknown";
  } finally {
    try {
      handle.close();
    } catch (error) {
      // A handle that cannot be closed is worth knowing about, but it must
      // not turn a verdict into a failed download.
      logAndCaptureError("Closing a downloaded file failed", error);
    }
  }
}

/**
 * Whether a finished download is provably not the complete file, by the one
 * sound signal each kind of download has.
 *
 * A direct download's Size is the file itself, so it is checked exactly. A
 * transcoded download's estimate is only a cap - a complete CRF encode can
 * land far below it - so it is never used to reject one; the file's own media
 * timeline is asked instead, and the download is kept whenever that cannot be
 * read.
 */
export async function isDownloadIncomplete(
  file: File,
  fileSize: number | undefined,
  mediaSource: Pick<
    MediaSourceInfo,
    "Size" | "TranscodingUrl" | "RunTimeTicks"
  >,
  runTimeTicks?: number | null,
): Promise<boolean> {
  // A finished download with no bytes is no video, whatever it was. An
  // unknown size is not zero: the probe reads the file itself.
  if (fileSize !== undefined && fileSize <= 0) return true;
  const expectedBytes = expectedDownloadSize(mediaSource);
  if (fileSize !== undefined && expectedBytes !== undefined) {
    return isTruncatedDownload(fileSize, expectedBytes);
  }
  // The item runtime can describe another version of the item (a different
  // cut): the selected source's own runtime is what was downloaded. A zero
  // there means "not stated", not "no duration".
  const sourceRuntime = mediaSource.RunTimeTicks;
  const runtime =
    typeof sourceRuntime === "number" && sourceRuntime > 0
      ? sourceRuntime
      : runTimeTicks;
  return (await probeDownloadedMedia(file, runtime)) === "incomplete";
}
