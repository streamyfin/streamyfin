import { stubReactNative } from "@/test-utils/reactNative";

stubReactNative();
jest.mock(
  "expo",
  () => jest.requireActual("@/test-utils/stubModules").expoWithoutNativeModule,
);

import { generateDownloadProfile } from "./download";
import { getSubtitleProfiles } from "./subtitles";

describe("generateDownloadProfile", () => {
  test("leaves the bitrate uncapped so Max means Max", () => {
    const profile = generateDownloadProfile("auto");

    expect(profile.MaxStreamingBitrate).toBe(999_999_999);
    expect(profile.MaxStaticBitrate).toBe(999_999_999);
  });

  // The 2024 download profile was written for downloads that were always transcoded to mp4,
  // which cannot hold an image subtitle, so it told the server the player could only have one
  // burned in. Once the same profile negotiated original-file downloads too, every embedded PGS
  // track of an original file was labelled burned in, could not be selected offline, and picking
  // one at full quality transcoded the whole video.
  test("lets the server keep image subtitles in an original file", () => {
    const profiles = generateDownloadProfile("auto").SubtitleProfiles ?? [];

    expect(profiles).toEqual(getSubtitleProfiles({ target: "mpv" }));
    for (const Format of ["pgssub", "vobsub", "dvdsub"]) {
      const embed = profiles.findIndex(
        (p) => p.Format === Format && p.Method === "Embed",
      );
      const encode = profiles.findIndex(
        (p) => p.Format === Format && p.Method === "Encode",
      );
      expect(embed).toBeGreaterThanOrEqual(0);
      expect(embed).toBeLessThan(encode);
    }
  });

  test("video transcoding profile requests a progressive http fmp4 stream", () => {
    const profile = generateDownloadProfile("auto");

    const video = profile.TranscodingProfiles?.find((p) => p.Type === "Video");

    expect(video).toEqual({
      Type: "Video",
      Context: "Streaming",
      Protocol: "http",
      Container: "mp4",
      VideoCodec: "av1,h264,hevc",
      AudioCodec: "aac,mp3,ac3,eac3",
      MaxAudioChannels: "6",
      Conditions: expect.any(Array),
      CopyTimestamps: false,
    });
  });

  test("transcoded downloads honor the audioTranscodeMode channel limit", () => {
    const channels = (mode: Parameters<typeof generateDownloadProfile>[0]) =>
      generateDownloadProfile(mode).TranscodingProfiles?.find(
        (profile) => profile.Type === "Video",
      )?.MaxAudioChannels;

    expect(channels("stereo")).toBe("2");
    expect(channels("5.1")).toBe("6");
    expect(channels("passthrough")).toBe("8");
    expect(channels("auto")).toBe("6");
  });
});
