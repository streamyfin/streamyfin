import { DOCUMENTS } from "@/test-utils/fileSystem";

import { getDownloadedItemById } from "./database";
import {
  finalizePendingDownload,
  type PendingDownload,
  pendingDownloadFileUri,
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

// The player goes back to them after an episode that lacks the language.
test("a finished download keeps which of its tracks were picked", () => {
  finalizePendingDownload(
    {
      ...record("item-1.source-1.mp4"),
      item: { Id: "item-1", Type: "Movie" },
      mediaSource: { Id: "source-1" },
      audioStreamIndex: 2,
      enqueuedAt: "2026-12-29T12:00:00.000Z",
      pickedTracks: { audio: true },
    },
    100,
  );

  expect(getDownloadedItemById("item-1")?.userData).toEqual({
    audioStreamIndex: 2,
    subtitleStreamIndex: -1,
    isTranscoded: false,
    pickedTracks: { audio: true, at: Date.UTC(2026, 11, 29, 12) },
  });
});
