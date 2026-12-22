import type { DeviceProfile } from "@jellyfin/sdk/lib/generated-client/models";
import { stubReactNative } from "@/test-utils/reactNative";

stubReactNative();
jest.mock(
  "expo",
  () => jest.requireActual("@/test-utils/stubModules").expoWithoutNativeModule,
);

import { generateDeviceProfile } from "./native";

describe("generateDeviceProfile", () => {
  test("video transcoding profile offers hevc alongside h264", () => {
    const profile = generateDeviceProfile({
      audioMode: "auto",
      supportsAv1Transcode: false,
    });

    const video = profile.TranscodingProfiles?.find((p) => p.Type === "Video");

    // The codec list must be comma-separated WITHOUT spaces: the server
    // splits on "," without trimming, so " hevc" never matches "hevc" and
    // HEVC would be silently dropped from transcode negotiation.
    expect(video).toEqual({
      Type: "Video",
      Context: "Streaming",
      Protocol: "hls",
      Container: "ts",
      VideoCodec: "h264,hevc",
      AudioCodec: "aac,mp3,ac3,dts",
      MaxAudioChannels: "6",
    });
  });
  test.each(["ios", "android"] as const)(
    "%s MPV offers AV1 with MP4 segments when supported",
    (platform) => {
      const video = generateDeviceProfile({
        platform,
        supportsAv1Transcode: true,
      }).TranscodingProfiles.find((p) => p.Type === "Video");
      expect(video?.VideoCodec).toBe("av1,h264,hevc");
      expect(video?.Container).toBe("mp4");
    },
  );
  test("android MPV keeps AV1 direct play but not AV1 transcodes without a hardware decoder", () => {
    const profile = generateDeviceProfile({
      platform: "android",
      supportsAv1: true,
      supportsAv1Transcode: false,
    });
    const direct = profile.DirectPlayProfiles.find((p) => p.Type === "Video");
    const video = profile.TranscodingProfiles.find((p) => p.Type === "Video");
    expect(direct?.VideoCodec?.split(",")).toContain("av1");
    expect(video?.VideoCodec).toBe("h264,hevc");
    expect(video?.Container).toBe("ts");
  });

  // Jellyfin 12 ignores the entry, but on 10.11 it is the only thing that
  // lets a Live TV channel served as an HLS manifest direct play. Drop it
  // once 10.11 is no longer supported, not before.
  test("MPV still lists hls as a direct play container for Jellyfin 10.11", () => {
    const direct = generateDeviceProfile({
      supportsAv1Transcode: false,
    }).DirectPlayProfiles.find((p) => p.Type === "Video");

    expect(direct?.Container?.split(",")).toContain("hls");
  });

  type Options = Parameters<typeof generateDeviceProfile>[0];
  const device = (
    hevcLevel: number | null,
    max8kFrameRate: { hevc: number; av1: number; vp9: number },
  ) => ({ decoders: { hevcLevel, max8kFrameRate } });
  const STOPS_AT_4K = { hevc: 0, av1: 0, vp9: 0 };

  const codecProfiles = (options: Options) =>
    (generateDeviceProfile(options) as DeviceProfile).CodecProfiles ?? [];
  const hevcLevel = (options: Options) =>
    codecProfiles(options)
      .flatMap((p) => p.Conditions ?? [])
      .find((c) => c.Property === "VideoLevel")?.Value;
  const sizeRules = (options: Options) =>
    codecProfiles(options).filter((p) =>
      p.Conditions?.some((c) => c.Property === "Width"),
    );
  /** `Width>=4097 VideoFramerate>=31`, for one codec's rule. */
  const appliesTo = (codec: string, options: Options) =>
    sizeRules(options)
      .find((p) => p.Codec === codec)
      ?.ApplyConditions?.map(
        (c) =>
          `${c.Property}${c.Condition === "GreaterThanEqual" ? ">=" : "<="}${c.Value}`,
      )
      .join(" ");

  test("MPV claims the HEVC level the device reports", () => {
    expect(hevcLevel(device(186, STOPS_AT_4K))).toBe("186");
  });

  test.each([120, null])("MPV claims level 5.1 when told %s", (level) => {
    expect(hevcLevel(device(level, STOPS_AT_4K))).toBe("153");
  });

  const PLAYERS = [
    ["MPV", {}],
    ["ExoPlayer", { player: "exoplayer", platform: "android" }],
  ] satisfies [string, Options][];

  test.each(PLAYERS)(
    "%s has no size rule when the device cannot be asked",
    (_, player) => {
      expect(sizeRules({ ...player, decoders: null })).toEqual([]);
    },
  );

  test("MPV claims level 5.1 when the device cannot be asked", () => {
    expect(hevcLevel({ decoders: null })).toBe("153");
  });

  test.each(PLAYERS)(
    "%s has anything wider than 4K converted to 4K when the device stops there",
    (_, player) => {
      const options = { ...player, ...device(183, STOPS_AT_4K) };
      expect(sizeRules(options).map((p) => p.Codec)).toEqual([
        "hevc,h265",
        "av1",
        "vp9",
        "h264",
      ]);
      for (const rule of sizeRules(options)) {
        expect(rule.Conditions).toEqual(
          ["Width", "Height"].map((Property) => ({
            Condition: "LessThanEqual",
            Property,
            Value: "3840",
            IsRequired: false,
          })),
        );
      }
      for (const codec of ["hevc,h265", "vp9"]) {
        expect(appliesTo(codec, options)).toBe("Width>=4097");
      }
    },
  );

  test("a device that decodes 8K is only spared the files too fast for it", () => {
    const options = device(183, { hevc: 60, av1: 30, vp9: 0 });
    expect(appliesTo("hevc,h265", options)).toBe(
      "Width>=4097 VideoFramerate>=61",
    );
    expect(appliesTo("av1", options)).toBe(
      "Width>=4097 VideoFramerate>=31 VideoLevel<=31",
    );
    expect(appliesTo("vp9", options)).toBe("Width>=4097");
  });

  // Jellyfin applies a codec's rule to a conversion only when it may convert to
  // that codec. The level keeps an 8K HEVC file, 180 and up, free to be copied.
  test("an AV1 or VP9 file is not converted to 8K H.264", () => {
    expect(appliesTo("h264", device(183, { hevc: 60, av1: 30, vp9: 0 }))).toBe(
      "Width>=4097 VideoLevel<=31",
    );
    expect(appliesTo("h264", device(183, { hevc: 60, av1: 30, vp9: 60 }))).toBe(
      "Width>=4097 VideoFramerate>=31 VideoLevel<=31",
    );
  });
});
