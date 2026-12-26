import { File } from "expo-file-system";
import {
  DOWNLOAD_MEDIA_MAX_BOX_BYTES,
  DOWNLOAD_MEDIA_MAX_BOXES,
} from "@/constants/Downloads";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import {
  box,
  concatBytes,
  ftyp,
  fullBox,
  mdat,
  mfra,
  moof,
  moov,
  mvex,
  tfdt,
  tfhd,
  tfra,
  traf,
  trak,
  transcodedMp4,
  trun,
  trunWithoutDurations,
  uint32Bytes,
  uint64Bytes,
} from "@/test-utils/mp4";
import { isDownloadIncomplete } from "./downloadedMedia";

const PATH = `${DOCUMENTS}/film.mp4`;
const ticks = (seconds: number) => seconds * JELLYFIN_TICKS_PER_SECOND;
const HEADER = concatBytes(ftyp(), moov(trak(1, 1000), mvex()));
const largeBox = (type: string, declared: number, body: Uint8Array) =>
  concatBytes(uint32Bytes(1), box(type).slice(4), uint64Bytes(declared), body);

/** Whether a transcode with these bytes is rejected, for a source of `runtime` seconds. */
const transcodeIncomplete = (bytes: Uint8Array, runtime?: number) => {
  fakeFiles.add(PATH);
  fakeFiles.setContent(PATH, bytes);
  return isDownloadIncomplete(new File(PATH), {
    item: {},
    mediaSource: {
      TranscodingUrl: "/videos/1/stream.mp4",
      RunTimeTicks: runtime === undefined ? undefined : ticks(runtime),
    },
  });
};

beforeEach(() => {
  fakeFiles.clear();
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  // Whatever the answer, the file is released.
  expect(fakeFiles.openHandles()).toBe(0);
  jest.restoreAllMocks();
});

describe("a transcode that is all there is kept", () => {
  it.each<[string, Uint8Array, number | undefined]>([
    [
      "its fragments reach the runtime",
      transcodedMp4({ mediaSeconds: 60 }),
      60,
    ],
    [
      "durations come from the track fragment default",
      transcodedMp4({
        mediaSeconds: 60,
        fragmentSeconds: 20,
        trunCarriesDurations: false,
      }),
      60,
    ],
    [
      "one fragment holds it all, as with audio alone",
      transcodedMp4({ mediaSeconds: 600, fragmentSeconds: 600 }),
      600,
    ],
    // The runtime is the source's longest track, kept in the transcode or not.
    [
      "another track of the source runs longer",
      transcodedMp4({ mediaSeconds: 1800 }),
      3600,
    ],
    ["it is a few seconds long", transcodedMp4({ mediaSeconds: 1 }), 3],
    ["the runtime is unknown", transcodedMp4({ mediaSeconds: 3 }), undefined],
    [
      "only the index after the media is cut",
      concatBytes(transcodedMp4({ mediaSeconds: 60 }), box("mfra").slice(0, 4)),
      60,
    ],
    ["it is a plain MP4", concatBytes(ftyp(), moov(trak(1, 1000)), mdat()), 60],
    [
      "a box size takes 64 bits",
      concatBytes(HEADER, largeBox("mdat", 32, new Uint8Array(16))),
      60,
    ],
  ])("%s", (_, bytes, runtime) => {
    expect(transcodeIncomplete(bytes, runtime)).toBe(false);
  });

  it("the longest track decides, each in its own timescale", () => {
    const bytes = concatBytes(
      ftyp(),
      moov(trak(1, 90_000), trak(2, 48_000), mvex()),
      moof(
        traf(tfhd(1), tfdt(0), trun([90_000 * 60])),
        traf(tfhd(2), tfdt(0, 0), trun([48_000 * 10])),
      ),
      mdat(),
    );
    expect(transcodeIncomplete(bytes, 60)).toBe(false);
  });
});

describe("a transcode that was cut is rejected", () => {
  const whole = transcodedMp4({ mediaSeconds: 60 });
  it.each<[string, Uint8Array, number | undefined]>([
    ["its fragments stop early", transcodedMp4({ mediaSeconds: 1790 }), 3600],
    ["the file ends inside its media", whole.slice(0, -4), 60],
    ["the media of the last fragment never came", whole.slice(0, -24), 60],
    ["only the header came", HEADER, undefined],
    ["the movie header never came", concatBytes(ftyp(), mdat()), 60],
    ["the media is an empty box", concatBytes(HEADER, mdat(0)), 60],
    ["it is empty", new Uint8Array(0), undefined],
  ])("%s", (_, bytes, runtime) => {
    expect(transcodeIncomplete(bytes, runtime)).toBe(true);
  });
});

// Layouts the builders do not write. A field read at the wrong place misjudges the end of the
// file, and the answer deletes it, so every field skipped over is a zero.
describe("a fragment with optional fields is read at the right places", () => {
  // Base data offset, sample description index, then the default duration.
  const fullTfhd = (duration: number) =>
    fullBox(
      "tfhd",
      0,
      0x1 | 0x2 | 0x8,
      uint32Bytes(1),
      uint64Bytes(0),
      uint32Bytes(0),
      uint32Bytes(duration),
    );
  // Data offset and first sample flags, then duration, size, flags and offset per sample.
  const fullTrun = (...durations: number[]) =>
    fullBox(
      "trun",
      0,
      0x1 | 0x4 | 0x100 | 0x200 | 0x400 | 0x800,
      uint32Bytes(durations.length),
      uint32Bytes(0),
      uint32Bytes(0),
      ...durations.flatMap((duration) => [
        uint32Bytes(duration),
        uint32Bytes(0),
        uint32Bytes(0),
        uint32Bytes(0),
      ]),
    );
  const file = (header: Uint8Array, ...run: Uint8Array[]) =>
    concatBytes(ftyp(), moov(header, mvex()), moof(traf(...run)), mdat());

  it.each<[string, Uint8Array, boolean]>([
    [
      "every per-sample field, the last sample reaching the runtime",
      file(trak(1, 1000), tfhd(1), tfdt(0), fullTrun(1000, 59_000)),
      false,
    ],
    [
      "every per-sample field, the samples stopping early",
      file(trak(1, 1000), tfhd(1), tfdt(0), fullTrun(1000, 10_000)),
      true,
    ],
    [
      "a default duration after the other track fields",
      file(trak(1, 1000), fullTfhd(60_000), tfdt(0), trunWithoutDurations()),
      false,
    ],
    [
      "64-bit dates in the track headers",
      file(trak(1, 1000, 0, 1), tfhd(1), tfdt(0), trun([10_000])),
      true,
    ],
  ])("%s", (_, bytes, cut) => {
    expect(transcodeIncomplete(bytes, 60)).toBe(cut);
  });
});

describe("a transcode nothing can be proven about is kept", () => {
  const fragment = (...children: Uint8Array[]) =>
    concatBytes(HEADER, moof(traf(...children)), mdat());
  it.each<[string, Uint8Array]>([
    ["another container", new Uint8Array(4096).fill(0x47)],
    ["a fragment without a start time", fragment(tfhd(1), trun([1000]))],
    [
      "a start time cut short",
      fragment(tfhd(1), box("tfdt", new Uint8Array(4)), trun([1000])),
    ],
    [
      "sample durations given nowhere",
      fragment(tfhd(1), tfdt(0), trunWithoutDurations()),
    ],
    [
      "more samples than the run holds",
      fragment(
        tfhd(1),
        tfdt(0),
        box("trun", uint32Bytes(0x100), uint32Bytes(9), uint32Bytes(1000)),
      ),
    ],
    [
      "a track the header does not declare",
      fragment(tfhd(7), tfdt(0), trun([1000])),
    ],
    [
      "media that runs to the end of the file",
      concatBytes(HEADER, uint32Bytes(0), mdat().slice(4)),
    ],
    [
      "a 64-bit size of zero",
      concatBytes(HEADER, largeBox("mdat", 0, new Uint8Array(16))),
    ],
    [
      "a fragment header too large to load",
      concatBytes(
        HEADER,
        moof(
          traf(tfhd(1), tfdt(0), trun([1000])),
          box("free", new Uint8Array(DOWNLOAD_MEDIA_MAX_BOX_BYTES)),
        ),
        mdat(),
      ),
    ],
    [
      "more boxes than are looked at",
      concatBytes(
        ftyp(),
        ...Array.from({ length: DOWNLOAD_MEDIA_MAX_BOXES }, () => box("free")),
      ),
    ],
  ])("%s", (_, bytes) => {
    expect(transcodeIncomplete(bytes, 3600)).toBe(false);
  });

  it("a file that cannot be opened", () => {
    const mediaSource = { TranscodingUrl: "/videos/1/stream.mp4" };
    expect(
      isDownloadIncomplete(new File(PATH), { item: {}, mediaSource }),
    ).toBe(false);
  });

  it("a file whose size cannot be read", () => {
    fakeFiles.setHandleSizeUnreadable(true);
    expect(transcodeIncomplete(HEADER, 60)).toBe(false);
  });
});

// Reading every box of a five-hour film, two per fragment, froze the app for seconds.
describe("a transcode that ends with an index of its fragments", () => {
  const FEW_READS = 12;
  const indexed = (mediaSeconds: number) =>
    transcodedMp4({ mediaSeconds, indexed: true });
  const plain = transcodedMp4({ mediaSeconds: 3600 });
  const short = transcodedMp4({ mediaSeconds: 1000 });
  const moofOffsets = (bytes: Uint8Array) => {
    const text = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
      "",
    );
    return [...text.matchAll(/moof/g)].map(({ index }) => index - 4);
  };

  it("is kept after a few reads when it reaches the runtime", () => {
    expect(transcodeIncomplete(indexed(3600), 3600)).toBe(false);
    expect(fakeFiles.handleReads()).toBeLessThanOrEqual(FEW_READS);
  });

  // A server that stops early still writes the index: it is no proof of a whole file.
  it("is rejected after a few reads when it stops early", () => {
    expect(transcodeIncomplete(indexed(1000), 3600)).toBe(true);
    expect(fakeFiles.handleReads()).toBeLessThanOrEqual(FEW_READS);
  });

  it.each<[string, (offsets: number[]) => Uint8Array]>([
    ["32-bit places", (offsets) => mfra(tfra(offsets, { version: 0 }))],
    ["wide numbers", (offsets) => mfra(tfra(offsets, { numberBytes: 4 }))],
    [
      "a track that ends sooner, and one without entries",
      (offsets) => mfra(tfra(offsets), tfra(offsets.slice(0, 3)), tfra([])),
    ],
  ])("reads an index with %s", (_, index) => {
    const withIndex = (bytes: Uint8Array) =>
      concatBytes(bytes, index(moofOffsets(bytes)));
    expect(transcodeIncomplete(withIndex(plain), 3600)).toBe(false);
    expect(transcodeIncomplete(withIndex(short), 3600)).toBe(true);
    expect(fakeFiles.handleReads()).toBeLessThanOrEqual(2 * FEW_READS);
  });

  it("is kept when only its last fragment has no media", () => {
    const end = moof(traf(tfhd(1), tfdt(90_000 * 3600), trun([0])));
    const bytes = concatBytes(plain, end, mdat(0));
    const index = mfra(tfra([plain.length]));
    expect(transcodeIncomplete(concatBytes(bytes, index), 3600)).toBe(false);
  });

  const lying = (size: number) =>
    box("mfra", box("mfro", uint32Bytes(0), uint32Bytes(size)));
  it.each<[string, Uint8Array]>([
    ["points at no fragment", mfra(tfra([plain.length - 20]))],
    ["points past the file", mfra(tfra([2 ** 40]))],
    ["lists nothing", mfra(tfra([]))],
    ["has no track", mfra()],
    ["counts more entries than it holds", mfra(tfra([0]).fill(9, 20, 24))],
    ["claims to be larger than the file", lying(2 ** 32 - 1)],
    ["claims to be empty", lying(0)],
    ["is cut", mfra(tfra(moofOffsets(plain))).slice(0, -6)],
  ])("falls back to reading every box when the index %s", (_, index) => {
    const cut = concatBytes(short, index);
    expect(transcodeIncomplete(concatBytes(plain, index), 3600)).toBe(false);
    expect(fakeFiles.handleReads()).toBeGreaterThan(3600);
    expect(transcodeIncomplete(cut, 3600)).toBe(true);
  });
});

it("measures a transcode against the version downloaded, not the item", () => {
  expect(transcodeIncomplete(transcodedMp4({ mediaSeconds: 90 }), 90)).toBe(
    false,
  );
  const incomplete = (version: number, main: number) =>
    isDownloadIncomplete(new File(PATH), {
      item: { RunTimeTicks: ticks(main) },
      mediaSource: {
        TranscodingUrl: "/videos/1/stream.mp4",
        RunTimeTicks: ticks(version),
      },
    });
  expect(incomplete(0, 90)).toBe(false);
  expect(incomplete(0, 600)).toBe(true);
  expect(incomplete(90, 600)).toBe(false);
});

describe("a direct download", () => {
  const incomplete = (
    bytes: number,
    Size?: number,
    hasContentLength?: boolean,
  ) => {
    fakeFiles.add(PATH);
    fakeFiles.setSize(PATH, bytes);
    return isDownloadIncomplete(new File(PATH), {
      item: {},
      mediaSource: { Size },
      hasContentLength,
    });
  };

  it.each([
    [499, 1000, true],
    [500, 1000, false],
    [499, undefined, false],
    [0, undefined, true],
  ])("of %s bytes without a length, for a source of %s", (bytes, Size, cut) => {
    expect(incomplete(bytes, Size, false)).toBe(cut);
  });

  // Size is what the last library scan saw. A source replaced since then by a much smaller file
  // came whole, and was deleted again at every attempt.
  it("is kept whatever the scanned size when its response had a length", () => {
    expect(incomplete(100, 1000, true)).toBe(false);
  });

  it("is kept when nobody saw whether its response had a length", () => {
    expect(incomplete(100, 1000, undefined)).toBe(false);
  });
});
