import {
  downloadTrack,
  getStoredSize,
  isCached,
  isPermanentDownloading,
  isPermanentlyDownloaded,
} from "@/providers/AudioStorage";
import { makeApi } from "@/test-utils/jellyfinApi";
import { getAudioStreamUrl } from "@/utils/jellyfin/audio/getAudioStreamUrl";
import { downloadTrackPermanently, trackOptionState } from "./trackDownloads";

jest.mock("@/providers/AudioStorage", () => ({
  downloadTrack: jest.fn(async () => {}),
  getStoredSize: jest.fn(),
  isCached: jest.fn(),
  isPermanentDownloading: jest.fn(),
  isPermanentlyDownloaded: jest.fn(),
}));
jest.mock("@/utils/jellyfin/audio/getAudioStreamUrl", () => ({
  getAudioStreamUrl: jest.fn(),
}));

const url = "https://jellyfin.example.com/Audio/stream";
const stream = (isTranscoding: boolean) =>
  jest.mocked(getAudioStreamUrl).mockResolvedValue({
    url,
    sessionId: null,
    mediaSource: { Container: "flac" },
    isTranscoding,
  });

test("a track the server sends as it is, is kept for good", async () => {
  stream(false);
  await downloadTrackPermanently(makeApi(), "user-1", "track-1");

  expect(downloadTrack).toHaveBeenCalledWith(
    "track-1",
    url,
    expect.objectContaining({ permanent: true, container: "flac" }),
  );
});

// A transcode is made on the fly: there is no file to keep.
test("a track the server transcodes is not", async () => {
  stream(true);
  await downloadTrackPermanently(makeApi(), "user-1", "track-1");

  expect(downloadTrack).not.toHaveBeenCalled();
});

test.each([
  ["nothing", {}, "none", false],
  ["a copy of the cache", { cached: true }, "none", true],
  ["on its way", { downloading: true }, "downloading", false],
  ["kept for good", { downloaded: true }, "downloaded", false],
] as const)(
  "%s on the phone",
  (_, storage: {
    cached?: boolean;
    downloading?: boolean;
    downloaded?: boolean;
  }, download, cached) => {
    jest.mocked(isCached).mockReturnValue(!!storage.cached);
    jest.mocked(isPermanentDownloading).mockReturnValue(!!storage.downloading);
    jest.mocked(isPermanentlyDownloaded).mockReturnValue(!!storage.downloaded);

    expect(trackOptionState({ Id: "track-1" })).toEqual({
      download,
      cached,
      hasAlbum: false,
      hasArtist: false,
    });
  },
);

test("the size of the copy on the phone", () => {
  jest.mocked(getStoredSize).mockReturnValue(1_234);
  expect(trackOptionState({ Id: "track-1" }).storedSize).toBe(1_234);
  expect(getStoredSize).toHaveBeenCalledWith("track-1");
});

test.each([
  [{ AlbumId: "a" }, true, false],
  [{ ParentId: "a" }, true, false],
  [{ ArtistItems: [{ Id: "b" }] }, false, true],
  [{ ArtistItems: [] }, false, false],
])("where %j leads", (item, hasAlbum, hasArtist) => {
  expect(trackOptionState(item)).toMatchObject({ hasAlbum, hasArtist });
});
