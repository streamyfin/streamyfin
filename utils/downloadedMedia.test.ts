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
  mdat,
  moof,
  moov,
  mvex,
  tfdt,
  tfhd,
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
