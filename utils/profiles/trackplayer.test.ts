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

/** As Jellyfin matches a file: its container and its codec, both by exact name. */
const playsAsIs = (
  options: Parameters<typeof generateTrackPlayerProfile>[0],
  container: string,
  codec: string,
) =>
  generateTrackPlayerProfile(options).DirectPlayProfiles?.some(
    (profile) =>
      profile.Container?.split(",").includes(container) &&
      profile.AudioCodec?.split(",").includes(codec),
  );

// Jellyfin names PCM by its sample format, so a bare "pcm" matched no file and
// every WAV and AIFF reached the phone as an mp3.
describe.each([
  ["music", false],
  ["a book", true],
])("uncompressed sound in %s", (_case, audiobook) => {
  test.each([
    ["ios", "wav", "pcm_s16le"],
    ["ios", "wav", "pcm_s24le"],
    ["ios", "wav", "pcm_f32le"],
    ["ios", "aiff", "pcm_s16be"],
    ["ios", "aiff", "pcm_s24be"],
    ["android", "wav", "pcm_s16le"],
    ["android", "wav", "pcm_s24le"],
    ["android", "wav", "pcm_f32le"],
  ] as const)("%s plays %s %s as it is", (platform, container, codec) => {
    expect(playsAsIs({ platform, audiobook }, container, codec)).toBe(true);
  });

  // ExoPlayer has no reader for the container.
  test("Android has an AIFF converted", () => {
    const options = { platform: "android", audiobook } as const;
    expect(playsAsIs(options, "aiff", "pcm_s16be")).toBe(false);
  });
});
