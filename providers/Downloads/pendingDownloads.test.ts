import { DOCUMENTS } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";

import {
  isPendingDownloadCurrent,
  type PendingDownload,
  pendingDownloadFileUri,
  savePendingDownload,
} from "./pendingDownloads";

const record = (videoFileName: string) =>
  ({ itemId: "item-1", videoFileName }) as PendingDownload;

describe("the video file of a pending download", () => {
  it("is the stored name, directly in Documents", () => {
    expect(pendingDownloadFileUri(record("show_s01e01.mp4"))).toBe(
      `${DOCUMENTS}/show_s01e01.mp4`,
    );
  });

  // The name is read back from storage, and a record saved before the name builders cleaned
  // what the server sends can still carry a path. Re-enqueueing such a record would hand
  // native a destination outside Documents, and finalizing it would store that path as the
  // download's video, which a later delete then removes.
  it.each([
    ["a parent-directory prefix", "../../Library/x.mp4"],
    ["a nested path", "sub/dir.mp4"],
    ["a backslash", "sub\\dir.mp4"],
    ["only a parent directory", ".."],
    ["nothing in it", ""],
  ])("is refused when the stored name has %s", (_label, videoFileName) => {
    expect(() => pendingDownloadFileUri(record(videoFileName))).toThrow();
  });
});

describe("whether a pending download is still current", () => {
  beforeEach(clearMmkv);

  const pending = (patch: Partial<PendingDownload>) =>
    ({
      itemId: "item-1",
      status: "downloading",
      enqueuedAt: "2026-01-01T00:00:00.000Z",
      inputUrl: "http://stream",
      videoFileName: "show.mp4",
      item: {},
      mediaSource: {},
      maxBitrate: {},
      deviceId: "device",
      ...patch,
    }) as PendingDownload;

  // The task id is bound after the record is saved: the completion event can
  // arrive while the stored record still has none.
  it("accepts an unbound current record", () => {
    savePendingDownload(pending({ taskId: undefined }));
    expect(isPendingDownloadCurrent(pending({ taskId: 7 }), 7)).toBe(true);
  });

  // The snapshot was read before the probe; the stored record may be bound by
  // the time the probe ends. Only the same transfer may settle it.
  it("matches a bound current record against the transfer's task", () => {
    savePendingDownload(pending({ taskId: 7 }));
    expect(isPendingDownloadCurrent(pending({ taskId: undefined }), 7)).toBe(
      true,
    );
    expect(isPendingDownloadCurrent(pending({ taskId: undefined }), 8)).toBe(
      false,
    );
    expect(isPendingDownloadCurrent(pending({ taskId: 8 }))).toBe(false);
  });

  it("rejects a replacement download with another enqueue time", () => {
    savePendingDownload(pending({ taskId: 7 }));
    expect(
      isPendingDownloadCurrent(
        pending({ taskId: 7, enqueuedAt: "2026-01-01T00:00:01.000Z" }),
      ),
    ).toBe(false);
  });
});
