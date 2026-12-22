/**
 * Byte-level builders for the tiny MP4s the download completeness specs feed
 * the fake file system. They mirror what a progressive Jellyfin transcode
 * writes: an `ftyp`, an empty fragmented `moov`, then `moof`/`mdat` pairs whose
 * `tfdt` and `trun` describe the media timeline.
 */

export const ascii = (text: string) =>
  Uint8Array.from(text, (character) => character.charCodeAt(0));

export const uint32Bytes = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0);
  return bytes;
};

export const uint64Bytes = (value: number) => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(Math.trunc(value)));
  return bytes;
};

export const concatBytes = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

/** One box: its 32-bit size, its four-character type, then the payload. */
export const box = (type: string, ...payload: Uint8Array[]) => {
  const body = concatBytes(...payload);
  return concatBytes(uint32Bytes(8 + body.length), ascii(type), body);
};

/** A full box: a version and flags word before the payload. */
export const fullBox = (
  type: string,
  version: number,
  flags: number,
  ...payload: Uint8Array[]
) => box(type, uint32Bytes((version << 24) | flags), ...payload);

export const ftyp = () =>
  box("ftyp", ascii("isom"), uint32Bytes(0), ascii("isomiso2"));

export const mvhd = (timescale: number, duration: number) =>
  fullBox(
    "mvhd",
    0,
    0,
    uint32Bytes(0),
    uint32Bytes(0),
    uint32Bytes(timescale),
    uint32Bytes(duration),
  );

export const tkhd = (trackId: number, version: 0 | 1 = 0) =>
  version === 1
    ? fullBox(
        "tkhd",
        1,
        0,
        uint64Bytes(0),
        uint64Bytes(0),
        uint32Bytes(trackId),
        uint32Bytes(0),
        uint64Bytes(0),
      )
    : fullBox(
        "tkhd",
        0,
        0,
        uint32Bytes(0),
        uint32Bytes(0),
        uint32Bytes(trackId),
        uint32Bytes(0),
        uint32Bytes(0),
      );

export const mdhd = (
  timescale: number,
  duration: number,
  version: 0 | 1 = 0,
) =>
  version === 1
    ? fullBox(
        "mdhd",
        1,
        0,
        uint64Bytes(0),
        uint64Bytes(0),
        uint32Bytes(timescale),
        uint64Bytes(duration),
        uint32Bytes(0),
      )
    : fullBox(
        "mdhd",
        0,
        0,
        uint32Bytes(0),
        uint32Bytes(0),
        uint32Bytes(timescale),
        uint32Bytes(duration),
        uint32Bytes(0),
      );

export const trak = (
  trackId: number,
  timescale: number,
  duration = 0,
  version: 0 | 1 = 0,
) =>
  box(
    "trak",
    tkhd(trackId, version),
    box("mdia", mdhd(timescale, duration, version)),
  );

export const moov = (...children: Uint8Array[]) =>
  box("moov", mvhd(1000, 0), ...children);

export const mvex = () => box("mvex");

export const tfhd = (trackId: number, defaultSampleDuration?: number) =>
  defaultSampleDuration === undefined
    ? fullBox("tfhd", 0, 0, uint32Bytes(trackId))
    : fullBox(
        "tfhd",
        0,
        0x8,
        uint32Bytes(trackId),
        uint32Bytes(defaultSampleDuration),
      );

export const tfdt = (decodeTime: number, version: 0 | 1 = 1) =>
  version === 0
    ? fullBox("tfdt", 0, 0, uint32Bytes(decodeTime))
    : fullBox("tfdt", 1, 0, uint64Bytes(decodeTime));

export const trun = (sampleDurations?: number[]) =>
  sampleDurations === undefined
    ? fullBox("trun", 0, 0, uint32Bytes(0))
    : fullBox(
        "trun",
        0,
        0x100,
        uint32Bytes(sampleDurations.length),
        ...sampleDurations.map(uint32Bytes),
      );

/**
 * A `trun` with no per-sample fields: the sample durations come from the
 * `tfhd` default, which is how a transcode with one sample per fragment
 * usually writes it.
 */
export const trunWithoutDurations = (sampleCount = 1) =>
  fullBox("trun", 0, 0, uint32Bytes(sampleCount));

export const traf = (...children: Uint8Array[]) => box("traf", ...children);

export const moof = (...trafs: Uint8Array[]) => box("moof", ...trafs);

export const mdat = (bytes = 16) => box("mdat", new Uint8Array(bytes));

/** One track's list of fragments. Each entry ends in three numbers of `numberBytes` bytes. */
export const tfra = (
  moofOffsets: number[],
  {
    version = 1,
    numberBytes = 1,
  }: { version?: 0 | 1; numberBytes?: 1 | 4 } = {},
) => {
  const wide = version === 1 ? uint64Bytes : uint32Bytes;
  return fullBox(
    "tfra",
    version,
    0,
    uint32Bytes(1),
    uint32Bytes(numberBytes === 4 ? 0b111111 : 0),
    uint32Bytes(moofOffsets.length),
    ...moofOffsets.map((offset) =>
      concatBytes(wide(0), wide(offset), new Uint8Array(3 * numberBytes)),
    ),
  );
};

/** The index ffmpeg ends a fragmented file with. Its own size is its last word. */
export const mfra = (...tracks: Uint8Array[]) => {
  const size = 8 + concatBytes(...tracks).length + 16;
  return box("mfra", ...tracks, fullBox("mfro", 0, 0, uint32Bytes(size)));
};

/**
 * A fragmented MP4 whose media timeline ends at `mediaSeconds`: a 2 s fragment
 * at a time, each with one sample of that length, the way a progressive
 * transcode writes them. `runtimeSeconds` is not stored in the file (an empty
 * fragmented moov carries no duration) - it is only what the spec passes to
 * the probe alongside. `indexed` ends it with the index of its fragments.
 */
export function transcodedMp4({
  mediaSeconds,
  timescale = 90_000,
  fragmentSeconds = 2,
  trackId = 1,
  trunCarriesDurations = true,
  indexed = false,
}: {
  mediaSeconds: number;
  timescale?: number;
  fragmentSeconds?: number;
  trackId?: number;
  trunCarriesDurations?: boolean;
  indexed?: boolean;
}): Uint8Array {
  if (fragmentSeconds <= 0) {
    throw new Error("fragmentSeconds must be positive, or the loop never ends");
  }
  const parts: Uint8Array[] = [ftyp(), moov(trak(trackId, timescale), mvex())];
  const moofOffsets: number[] = [];
  let written = concatBytes(...parts).length;
  let start = 0;
  while (start < mediaSeconds) {
    const duration = Math.min(fragmentSeconds, mediaSeconds - start);
    const sampleDuration = Math.round(duration * timescale);
    const fragment = concatBytes(
      moof(
        traf(
          tfhd(trackId, trunCarriesDurations ? undefined : sampleDuration),
          tfdt(Math.round(start * timescale)),
          trunCarriesDurations
            ? trun([sampleDuration])
            : trunWithoutDurations(),
        ),
      ),
      mdat(),
    );
    parts.push(fragment);
    moofOffsets.push(written);
    written += fragment.length;
    start += duration;
  }
  if (indexed) parts.push(mfra(tfra(moofOffsets)));
  return concatBytes(...parts);
}
