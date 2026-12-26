import { type File, type FileHandle, FileMode } from "expo-file-system";
import {
  DOWNLOAD_MEDIA_MAX_BOX_BYTES,
  DOWNLOAD_MEDIA_MAX_BOXES,
  DOWNLOAD_MIN_COMPLETION_FRACTION,
  DOWNLOAD_MISSING_MEDIA_FRACTION,
  DOWNLOAD_MISSING_MEDIA_SECONDS,
} from "@/constants/Downloads";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import type { PendingDownload } from "@/providers/Downloads/pendingDownloads";
import { logAndCaptureError } from "@/utils/log";

// Everything below reads an MP4 through DataView on purpose: a structure that lies about its
// size makes DataView throw, and isDownloadIncomplete keeps any file it could not read.

const LARGE_BOX_HEADER_BYTES = 16;
const BOX_HEADER_BYTES = 8;
/** The box a fragment index ends with, and so the file: its last word is the index's size. */
const INDEX_END_BYTES = 16;
/** The boxes that carry the media or describe it: a file that ends inside one was cut. */
const MEDIA_BOXES = ["moov", "moof", "mdat"];

function readAt(handle: FileHandle, offset: number, length: number): DataView {
  handle.offset = offset;
  const bytes = handle.readBytesSync(length);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const uint64 = (view: DataView, at: number) =>
  view.getUint32(at) * 2 ** 32 + view.getUint32(at + 4);

function boxHeader(view: DataView, at: number) {
  const size = view.getUint32(at);
  const type = String.fromCharCode(
    ...[4, 5, 6, 7].map((byte) => view.getUint8(at + byte)),
  );
  return size === 1
    ? { type, size: uint64(view, at + 8), headerSize: LARGE_BOX_HEADER_BYTES }
    : { type, size, headerSize: BOX_HEADER_BYTES };
}

/** The bodies of the boxes of one type directly inside `parent`. */
function children(parent: DataView, wanted: string): DataView[] {
  const found: DataView[] = [];
  let at = 0;
  while (at < parent.byteLength) {
    const { type, size, headerSize } = boxHeader(parent, at);
    const start = parent.byteOffset + at + headerSize;
    const body = new DataView(parent.buffer, start, size - headerSize);
    if (type === wanted) found.push(body);
    at += size;
  }
  return found;
}

function child(parent: DataView, wanted: string): DataView {
  const [body] = children(parent, wanted);
  if (!body) throw new Error(`MP4 box missing: ${wanted}`);
  return body;
}

/** The field after the two dates of a tkhd (track id) or mdhd (timescale): 64-bit dates in v1. */
const fieldAfterDates = (view: DataView) =>
  view.getUint32(view.getUint8(0) === 1 ? 20 : 12);

function samplesDuration(trun: DataView, tfhd: DataView): number {
  const flags = trun.getUint32(0);
  const samples = trun.getUint32(4);
  if (!(flags & 0x100)) {
    const tfhdFlags = tfhd.getUint32(0);
    if (!(tfhdFlags & 0x8)) throw new Error("MP4 sample durations missing");
    const at = 8 + (tfhdFlags & 0x1 ? 8 : 0) + (tfhdFlags & 0x2 ? 4 : 0);
    return samples * tfhd.getUint32(at);
  }
  const stride =
    4 * [0x100, 0x200, 0x400, 0x800].filter((field) => flags & field).length;
  let at = 8 + (flags & 0x1 ? 4 : 0) + (flags & 0x4 ? 4 : 0);
  let total = 0;
  for (let sample = 0; sample < samples; sample++, at += stride) {
    total += trun.getUint32(at);
  }
  return total;
}

/** The second at which the longest track of a fragment ends. */
function fragmentEnd(moof: DataView, moov: DataView): number {
  const timescales = new Map(
    children(moov, "trak").map((trak) => [
      fieldAfterDates(child(trak, "tkhd")),
      fieldAfterDates(child(child(trak, "mdia"), "mdhd")),
    ]),
  );
  const ends = children(moof, "traf").map((traf) => {
    const tfhd = child(traf, "tfhd");
    const tfdt = child(traf, "tfdt");
    const timescale = timescales.get(tfhd.getUint32(4));
    if (!timescale) throw new Error("MP4 fragment of an undeclared track");
    const start = tfdt.getUint8(0) === 1 ? uint64(tfdt, 4) : tfdt.getUint32(4);
    return children(traf, "trun").reduce(
      (end, trun) => end + samplesDuration(trun, tfhd) / timescale,
      start / timescale,
    );
  });
  return Math.max(...ends);
}

/** The place of the last fragment one track of the index lists, 0 when it lists none. */
function lastEntry(tfra: DataView): number {
  const entries = tfra.getUint32(12);
  if (entries === 0) return 0;
  const wide = tfra.getUint8(0) === 1;
  // Each entry ends in three numbers of one to four bytes, two bits each to say how many.
  const lengths = tfra.getUint32(8);
  const numbers = [4, 2, 0].reduce(
    (total, shift) => total + ((lengths >> shift) & 3) + 1,
    0,
  );
  const at = 16 + (entries - 1) * ((wide ? 16 : 8) + numbers);
  return wide ? uint64(tfra, at + 8) : tfra.getUint32(at + 4);
}

/**
 * Where the last fragment starts, from the index ffmpeg ends a file with. Undefined when there
 * is no index, or none to rely on: only a place that holds a fragment is worth going to.
 */
function lastFragment(handle: FileHandle, size: number): number | undefined {
  try {
    const end = readAt(handle, size - INDEX_END_BYTES, INDEX_END_BYTES);
    if (boxHeader(end, 0).type !== "mfro") return undefined;
    const indexSize = end.getUint32(12);
    // A negative place must never reach the native handle, which takes an unsigned one on iOS.
    if (indexSize > Math.min(size, DOWNLOAD_MEDIA_MAX_BOX_BYTES)) {
      return undefined;
    }
    const indexStart = size - indexSize;
    const index = child(readAt(handle, indexStart, indexSize), "mfra");
    const at = Math.max(...children(index, "tfra").map(lastEntry));
    if (!(at > 0 && at < indexStart)) return undefined;
    const header = readAt(handle, at, LARGE_BOX_HEADER_BYTES);
    return boxHeader(header, 0).type === "moof" ? at : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether an MP4 lacks media it should hold. Only box headers, the movie header and the last
 * fragment are read. The headers between those two are skipped when the file has an index: a
 * long film has thousands, and reading them all froze the app. An index proves nothing more, as
 * a server that stops early writes one too. False when nothing can be said, as for any other
 * container.
 */
function lacksMedia(handle: FileHandle, size: number, runtime?: number) {
  let moov: { offset: number; size: number } | undefined;
  let lastMoof: typeof moov;
  let hasMedia = false;
  let lastType: string | undefined;

  let boxes = 0;
  for (let at = 0; at + BOX_HEADER_BYTES <= size; ) {
    if (++boxes > DOWNLOAD_MEDIA_MAX_BOXES) return false;
    const box = boxHeader(readAt(handle, at, LARGE_BOX_HEADER_BYTES), 0);
    if (at === 0 && box.type !== "ftyp") return false;
    // Size 0 is a box that runs to the end of the file, however much of it arrived.
    if (box.size < box.headerSize) return false;
    if (at + box.size > size) {
      if (MEDIA_BOXES.includes(box.type)) return true;
      break;
    }
    const body = {
      offset: at + box.headerSize,
      size: box.size - box.headerSize,
    };
    if (box.type === "moov") moov = body;
    if (box.type === "moof") lastMoof = body;
    if (box.type === "mdat" && body.size > 0) hasMedia = true;
    lastType = box.type;
    at += box.size;
    if (box.type === "moov") {
      const last = lastFragment(handle, size);
      if (last !== undefined && last > at) {
        at = last;
        // The fragments skipped had some, whatever the last one holds.
        hasMedia = true;
      }
    }
  }

  if (!moov || !hasMedia || lastType === "moof") return true;
  // Without fragments, the declared sizes were all there is to check, and they hold.
  if (!lastMoof || !runtime) return false;
  if (Math.max(moov.size, lastMoof.size) > DOWNLOAD_MEDIA_MAX_BOX_BYTES) {
    return false;
  }
  const [moovBody, moofBody] = [moov, lastMoof].map(({ offset, size }) =>
    readAt(handle, offset, size),
  );
  const missing = runtime - fragmentEnd(moofBody, moovBody);
  return (
    missing >
    Math.max(
      DOWNLOAD_MISSING_MEDIA_SECONDS,
      runtime * DOWNLOAD_MISSING_MEDIA_FRACTION,
    )
  );
}

/**
 * Whether a finished download is provably cut short. Native cannot tell: a response without a
 * Content-Length that ends early ends as cleanly as a whole one. A file nothing can be proven
 * about is not incomplete, since the answer deletes it.
 *
 * A direct download is the source file, so its Size is the measure, and only when the response
 * is known to have had no length: with one, the HTTP stack never passes a short body off as whole
 * (Android fails it, iOS resumes it), and Size is as old as the last library scan. A transcode
 * has no size: its bitrate is a cap that a complete encode can stay far below, so the file
 * itself is read.
 *
 * Synchronous on purpose: the caller settles the download in the same turn, so no other event
 * can settle it in between, and iOS cannot suspend the app halfway through.
 */
export function isDownloadIncomplete(
  file: File,
  {
    item,
    mediaSource,
    hasContentLength,
  }: Pick<PendingDownload, "item" | "mediaSource" | "hasContentLength">,
): boolean {
  let handle: FileHandle | undefined;
  try {
    handle = file.open(FileMode.ReadOnly);
    const size = handle.size;
    if (size === null) return false;
    if (size === 0) return true;
    if (!mediaSource.TranscodingUrl) {
      return (
        hasContentLength === false &&
        size < (mediaSource.Size ?? 0) * DOWNLOAD_MIN_COMPLETION_FRACTION
      );
    }
    // The item describes its main version, which can be another cut than the one downloaded.
    const ticks = mediaSource.RunTimeTicks || item.RunTimeTicks || 0;
    return lacksMedia(handle, size, ticks / JELLYFIN_TICKS_PER_SECOND);
  } catch (error) {
    logAndCaptureError("Checking a finished download failed", error);
    return false;
  } finally {
    handle?.close();
  }
}
