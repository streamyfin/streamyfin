import { stubReactNative } from "@/test-utils/reactNative";

stubReactNative();

import { generateTrackPlayerProfile } from "./trackplayer";

const audioTranscode = (
  options: Parameters<typeof generateTrackPlayerProfile>[0],
) =>
  generateTrackPlayerProfile(options).TranscodingProfiles?.find(
    (profile) => profile.Type === "Audio",
  );

// AVPlayer plays a progressive mp3 transcode at 1x only, with no length and
// nothing to seek in: a book, played at its own speed, needs HLS on iOS.
describe("the track player's transcode", () => {
  test("a book on iOS is transcoded to HLS", () => {
    expect(audioTranscode({ platform: "ios", audiobook: true })).toEqual(
      expect.objectContaining({
        Protocol: "hls",
        Container: "mp4",
        AudioCodec: "aac",
      }),
    );
  });

  test.each([
    ["music on iOS", { platform: "ios" as const }],
    ["a book on Android", { platform: "android" as const, audiobook: true }],
  ])("%s stays a progressive mp3", (_case, options) => {
    expect(audioTranscode(options)).toEqual(
      expect.objectContaining({ Protocol: "http", Container: "mp3" }),
    );
  });
});
