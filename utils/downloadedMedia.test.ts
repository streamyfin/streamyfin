import { File } from "expo-file-system";
import { DOWNLOAD_MEDIA_PROBE_MAX_BOX_BYTES } from "@/constants/Downloads";
import { DOCUMENTS, fakeFiles } from "@/test-utils/fileSystem";
import {
  ascii,
  box,
  concatBytes,
  ftyp,
  fullBox,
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
  uint32Bytes,
  uint64Bytes,
} from "@/test-utils/mp4";
import { isDownloadIncomplete, probeDownloadedMedia } from "./downloadedMedia";

const VIDEO = `${DOCUMENTS}/movie.mp4`;
const SECOND_TICKS = 10_000_000;
// One hour, in ticks.
const HOUR_TICKS = 3600 * SECOND_TICKS;
const HOUR_SECONDS = 3600;

const put = (bytes: Uint8Array) => {
  fakeFiles.add(VIDEO);
  fakeFiles.setContent(VIDEO, bytes);
};

const probe = (runTimeTicks?: number) =>
  probeDownloadedMedia(new File(VIDEO), runTimeTicks);

beforeEach(() => {
  fakeFiles.clear();
  jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe("probeDownloadedMedia", () => {
  test("a fragmented MP4 whose timeline reaches the runtime is complete", async () => {
    put(transcodedMp4({ mediaSeconds: HOUR_SECONDS }));
    await expect(probe(HOUR_TICKS)).resolves.toBe("complete");
  });

  test("a tiny complete file is complete: the size is not what is judged", async () => {
    // A CRF encode of simple content: a few hundred bytes of media for an
    // hour-long item. A size-based check would call this truncated.
    put(transcodedMp4({ mediaSeconds: HOUR_SECONDS }));
    await expect(probe(HOUR_TICKS)).resolves.toBe("complete");
  });

  test("a fragment timeline short of the runtime is incomplete", async () => {
    put(transcodedMp4({ mediaSeconds: 10 }));
    await expect(probe(HOUR_TICKS)).resolves.toBe("incomplete");
  });

  test("the runtime tolerance is the boundary", async () => {
    put(transcodedMp4({ mediaSeconds: HOUR_SECONDS - 4 }));
    await expect(probe(HOUR_TICKS)).resolves.toBe("complete");
    put(transcodedMp4({ mediaSeconds: HOUR_SECONDS - 6 }));
    await expect(probe(HOUR_TICKS)).resolves.toBe("incomplete");
  });

  test("a header with no media behind it is incomplete", async () => {
    put(concatBytes(ftyp(), moov(trak(1, 90_000), mvex())));
    await expect(probe(HOUR_TICKS)).resolves.toBe("incomplete");
  });

  test("an MP4 with no movie header is incomplete", async () => {
    put(
      concatBytes(ftyp(), moof(traf(tfhd(1), tfdt(0), trun([90_000]))), mdat()),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("incomplete");
  });

  test("a file cut inside a box is incomplete", async () => {
    const whole = transcodedMp4({ mediaSeconds: HOUR_SECONDS });
    // The last box is an mdat; keep only its first bytes.
    put(whole.slice(0, whole.length - 4));
    await expect(probe(HOUR_TICKS)).resolves.toBe("incomplete");
  });

  test("a fragment header with no media after it is incomplete", async () => {
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000), mvex()),
        moof(traf(tfhd(1), tfdt(0), trun([90_000]))),
      ),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("incomplete");
  });

  test("a file that is not an MP4 is unknown, not judged", async () => {
    // An MPEG-TS transcode: sync bytes every 188 bytes, no MP4 box at all.
    const ts = new Uint8Array(188 * 2);
    ts[0] = 0x47;
    ts[188] = 0x47;
    put(ts);
    await expect(probe(HOUR_TICKS)).resolves.toBe("unknown");
  });

  test("without a runtime a fragment timeline proves nothing", async () => {
    put(transcodedMp4({ mediaSeconds: 10 }));
    await expect(probe()).resolves.toBe("unknown");
  });

  test("sample durations fall back to the tfhd default", async () => {
    put(
      transcodedMp4({
        mediaSeconds: HOUR_SECONDS,
        trunCarriesDurations: false,
      }),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("complete");
  });

  test("a trun with no durations and no default leaves the end unknown", async () => {
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000), mvex()),
        moof(traf(tfhd(1), tfdt(0), trun())),
        mdat(),
      ),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("unknown");
  });

  test("a version 0 tfdt is read", async () => {
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000), mvex()),
        moof(
          traf(tfhd(1), tfdt(90_000 * (HOUR_SECONDS - 1), 0), trun([90_000])),
        ),
        mdat(),
      ),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("complete");
  });

  test("the longest track decides, each in its own timescale", async () => {
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000), trak(2, 48_000), mvex()),
        moof(
          traf(tfhd(1), tfdt(90_000 * 10), trun([90_000])),
          traf(tfhd(2), tfdt(48_000 * (HOUR_SECONDS - 1)), trun([48_000])),
        ),
        mdat(),
      ),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("complete");
  });

  test("a track with no timescale proves nothing", async () => {
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 0), mvex()),
        moof(traf(tfhd(1), tfdt(0), trun([90_000]))),
        mdat(),
      ),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("unknown");
  });

  test("version 1 track boxes are read", () => {
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000, 0, 1), mvex()),
        moof(traf(tfhd(1), tfdt(90_000 * 59), trun([90_000]))),
        mdat(),
      ),
    );
    return expect(probe(60 * SECOND_TICKS)).resolves.toBe("complete");
  });

  test("tfhd optional fields are skipped to reach the default duration", () => {
    const tfhdWithOffsets = fullBox(
      "tfhd",
      0,
      0x1 | 0x2 | 0x8,
      uint32Bytes(1), // track id
      uint64Bytes(0), // base-data-offset
      uint32Bytes(1), // sample-description-index
      uint32Bytes(90_000), // default sample duration
    );
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000), mvex()),
        moof(traf(tfhdWithOffsets, tfdt(90_000 * 59), trun(undefined))),
        mdat(),
      ),
    );
    return expect(probe(60 * SECOND_TICKS)).resolves.toBe("complete");
  });

  test("per-sample durations are read past the size field", () => {
    const trunWithSizes = fullBox(
      "trun",
      0,
      0x100 | 0x200,
      uint32Bytes(2),
      uint32Bytes(45_000),
      uint32Bytes(1000),
      uint32Bytes(45_000),
      uint32Bytes(1000),
    );
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000), mvex()),
        moof(traf(tfhd(1), tfdt(90_000 * 59), trunWithSizes)),
        mdat(),
      ),
    );
    return expect(probe(60 * SECOND_TICKS)).resolves.toBe("complete");
  });

  test("a malformed box size is not judged", () => {
    put(concatBytes(ftyp(), uint32Bytes(4), ascii("mdat")));
    return expect(probe(HOUR_TICKS)).resolves.toBe("unknown");
  });

  test("an oversized 64-bit box size is not judged", () => {
    put(
      concatBytes(
        ftyp(),
        uint32Bytes(1),
        ascii("mdat"),
        uint32Bytes(0x20_00_00),
        uint32Bytes(0),
      ),
    );
    return expect(probe(HOUR_TICKS)).resolves.toBe("unknown");
  });

  test("trailing bytes after complete media do not condemn it", () => {
    put(
      concatBytes(
        transcodedMp4({ mediaSeconds: 60 }),
        new Uint8Array([1, 2, 3]),
      ),
    );
    return expect(probe(60 * SECOND_TICKS)).resolves.toBe("complete");
  });

  test("a movie header duration at the runtime is complete", () => {
    put(concatBytes(ftyp(), moov(trak(1, 90_000, 60 * 90_000)), mdat()));
    return expect(probe(60 * SECOND_TICKS)).resolves.toBe("complete");
  });

  test("a fragment box too large to read is not judged", () => {
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000), mvex()),
        box("moof", new Uint8Array(DOWNLOAD_MEDIA_PROBE_MAX_BOX_BYTES + 1)),
        mdat(),
      ),
    );
    return expect(probe(HOUR_TICKS)).resolves.toBe("unknown");
  });

  test("a read that fails is unknown, and the file is released", async () => {
    const bytes = transcodedMp4({ mediaSeconds: 60 });
    bytes.subarray = () => {
      throw new Error("read failed");
    };
    put(bytes);
    await expect(probe(60 * SECOND_TICKS)).resolves.toBe("unknown");
    expect(fakeFiles.openHandles()).toBe(0);
  });

  test("a 64-bit box size is read", async () => {
    const plain = transcodedMp4({ mediaSeconds: HOUR_SECONDS });
    const moovStart = ftyp().length;
    const moovSize = new DataView(
      plain.buffer,
      plain.byteOffset + moovStart,
      4,
    ).getUint32(0);
    const largeMoov = concatBytes(
      uint32Bytes(1),
      ascii("moov"),
      uint64Bytes(moovSize + 8),
      plain.subarray(moovStart + 8, moovStart + moovSize),
    );
    put(
      concatBytes(
        plain.subarray(0, moovStart),
        largeMoov,
        plain.subarray(moovStart + moovSize),
      ),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("complete");
  });

  test("a box too large to read is not judged", async () => {
    put(
      concatBytes(
        ftyp(),
        box("moov", new Uint8Array(DOWNLOAD_MEDIA_PROBE_MAX_BOX_BYTES + 1)),
        moof(traf(tfhd(1), tfdt(0), trun([90_000]))),
        mdat(),
      ),
    );
    await expect(probe(HOUR_TICKS)).resolves.toBe("unknown");
  });

  test("a plain MP4 with every box present is complete", async () => {
    put(concatBytes(ftyp(), moov(trak(1, 90_000, 60 * 90_000)), mdat(4096)));
    await expect(probe(600_000_000)).resolves.toBe("complete");
  });

  test("a plain MP4 cut inside its media is incomplete", async () => {
    const whole = concatBytes(
      ftyp(),
      moov(trak(1, 90_000, 60 * 90_000)),
      mdat(4096),
    );
    put(whole.slice(0, whole.length - 100));
    await expect(probe(600_000_000)).resolves.toBe("incomplete");
  });

  test("a plain MP4 whose last box runs to the end is not judged", async () => {
    put(
      concatBytes(
        ftyp(),
        moov(trak(1, 90_000, 60 * 90_000)),
        uint32Bytes(0),
        ascii("mdat"),
        new Uint8Array(1024),
      ),
    );
    await expect(probe(600_000_000)).resolves.toBe("unknown");
  });

  test("a moov duration short of the runtime is incomplete", async () => {
    put(concatBytes(ftyp(), moov(trak(1, 90_000, 30 * 90_000)), mdat(4096)));
    await expect(probe(HOUR_TICKS)).resolves.toBe("incomplete");
  });

  test("a file that cannot be opened is unknown", async () => {
    await expect(probe(HOUR_TICKS)).resolves.toBe("unknown");
  });

  test("an empty file is incomplete", async () => {
    fakeFiles.add(VIDEO);
    await expect(probe(HOUR_TICKS)).resolves.toBe("incomplete");
  });
});

describe("isDownloadIncomplete", () => {
  const direct = { Size: 1_000_000 };
  const transcoded = {
    Size: 1_000_000,
    TranscodingUrl: "/videos/1/stream.mp4",
  };

  test("a direct download is judged by its exact size", async () => {
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 100);
    await expect(
      isDownloadIncomplete(new File(VIDEO), 100, direct, HOUR_TICKS),
    ).resolves.toBe(true);
  });

  test("a transcode is judged by its media, not its size", async () => {
    put(transcodedMp4({ mediaSeconds: HOUR_SECONDS }));
    // Far below any estimate for the hour, and still complete.
    await expect(
      isDownloadIncomplete(new File(VIDEO), 400, transcoded, HOUR_TICKS),
    ).resolves.toBe(false);
    put(transcodedMp4({ mediaSeconds: 10 }));
    await expect(
      isDownloadIncomplete(new File(VIDEO), 400, transcoded, HOUR_TICKS),
    ).resolves.toBe(true);
  });

  test("a transcode whose media cannot be read is kept", async () => {
    fakeFiles.add(VIDEO);
    fakeFiles.setSize(VIDEO, 400);
    await expect(
      isDownloadIncomplete(new File(VIDEO), 400, transcoded, HOUR_TICKS),
    ).resolves.toBe(false);
  });

  test("a download with no bytes is incomplete", async () => {
    fakeFiles.add(VIDEO);
    await expect(
      isDownloadIncomplete(new File(VIDEO), 0, transcoded, HOUR_TICKS),
    ).resolves.toBe(true);
  });
});
