import type {
  DeviceProfile,
  ProfileCondition,
} from "@jellyfin/sdk/lib/generated-client/models";
import { stubReactNative } from "@/test-utils/reactNative";

stubReactNative();
jest.mock(
  "expo",
  () => jest.requireActual("@/test-utils/stubModules").expoWithoutNativeModule,
);

import * as codecSupport from "./codecSupport";
import { generateDownloadProfile } from "./download";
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
      Conditions: expect.any(Array),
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

  describe("PCM sound", () => {
    const NAMES = [
      "pcm_s16le",
      "pcm_s16be",
      "pcm_s24le",
      "pcm_s24be",
      "pcm_s32le",
      "pcm_s32be",
      "pcm_f32le",
      "pcm_bluray",
    ];
    const directSound = (profile: DeviceProfile) =>
      profile.DirectPlayProfiles?.find(
        (p) => p.Type === "Video",
      )?.AudioCodec?.split(",") ?? [];
    const convertedTo = (profile: DeviceProfile) =>
      profile.TranscodingProfiles?.flatMap(
        (p) => p.AudioCodec?.split(",") ?? [],
      ) ?? [];

    // Jellyfin names PCM by its sample format, so a bare "pcm" matched no file.
    test.each(["ios", "android"] as const)(
      "%s MPV plays it as it is in a video, in the formats Jellyfin names",
      (platform) => {
        for (const audioMode of [
          "auto",
          "stereo",
          "5.1",
          "passthrough",
        ] as const)
          expect(
            directSound(generateDeviceProfile({ platform, audioMode })),
          ).toEqual(expect.arrayContaining(NAMES));
        const direct = directSound(generateDeviceProfile({ platform }));
        expect(direct).not.toContain("pcm");
        // A format off the list is converted, as before.
        expect(direct).not.toContain("pcm_f64le");
      },
    );

    test("plays as it is in a download too", () => {
      expect(directSound(generateDownloadProfile())).toEqual(
        directSound(generateDeviceProfile()),
      );
      expect(directSound(generateDownloadProfile())).toContain("pcm_s24le");
    });

    test("is never what a sound is converted to", () => {
      const profiles = [
        generateDeviceProfile({ platform: "ios" }),
        generateDeviceProfile({ platform: "android" }),
        generateDeviceProfile({ platform: "android", player: "exoplayer" }),
        generateDownloadProfile(),
      ];
      expect(
        profiles.flatMap(convertedTo).filter((c) => c.startsWith("pcm")),
      ).toEqual([]);
    });

    // Media3 reads no 24-bit PCM from a MOV: it would play without sound.
    test("stays converted for ExoPlayer", () => {
      const profile = generateDeviceProfile({
        platform: "android",
        player: "exoplayer",
      });
      expect(directSound(profile).join()).toBe(
        "vorbis,opus,flac,alac,pcm,mp3,aac,ac3,eac3,dts,dtshd,truehd",
      );
    });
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
  type FrameRates = codecSupport.VideoDecoders["max8kFrameRate"];
  const STOPS_AT_4K: FrameRates = { hevc: 0, av1: 0, vp9: 0 };
  const device = (
    max8kFrameRate: Partial<FrameRates>,
    hevcLevel: number | null = 183,
  ) => ({
    decoders: {
      hevcLevel,
      max8kFrameRate: { ...STOPS_AT_4K, ...max8kFrameRate },
    },
  });

  const codecProfiles = (options: Options) =>
    (generateDeviceProfile(options) as DeviceProfile).CodecProfiles ?? [];
  const hevcLevel = (options: Options) =>
    codecProfiles(options)
      .flatMap((p) => p.Conditions ?? [])
      .find((c) => c.Property === "VideoLevel")?.Value;

  // The levels and profiles are the ones Jellyfin reads in real 8K files.
  const SIZE_8K = { Width: 7680, Height: 4320, VideoFramerate: 24 };
  const FILES = {
    hevc: { ...SIZE_8K, VideoLevel: 180, VideoProfile: "Main 10" },
    av1: { ...SIZE_8K, VideoLevel: 16, VideoProfile: "Main" },
    vp9: { ...SIZE_8K, VideoLevel: -99, VideoProfile: "Profile 2" },
    h264: { ...SIZE_8K, VideoLevel: 60, VideoProfile: "High" },
  };
  type Codec = keyof typeof FILES;
  type File = Record<string, number | string | undefined>;
  const CODECS = Object.keys(FILES) as Codec[];
  const ASKED = ["hevc", "av1", "vp9"] as const;

  /** As Jellyfin's ConditionProcessor does, for the conditions this spec is about. */
  const meets = (condition: ProfileCondition, file: File) => {
    const property = condition.Property ?? "";
    if (!(property in file)) return true;
    const value = file[property];
    if (value === undefined) return !condition.IsRequired;
    if (condition.Condition === "EqualsAny")
      return condition.Value?.split("|").includes(String(value)) ?? false;
    return condition.Condition === "GreaterThanEqual"
      ? Number(value) >= Number(condition.Value)
      : Number(value) <= Number(condition.Value);
  };
  /** What the rules of these codecs ask of the file. */
  const asked = (profile: DeviceProfile, codecs: string[], file: File) =>
    (profile.CodecProfiles ?? [])
      .filter(
        (rule) =>
          rule.Codec?.split(",").some((codec) => codecs.includes(codec)) &&
          (rule.ApplyConditions ?? []).every((c) => meets(c, file)),
      )
      .flatMap((rule) => rule.Conditions ?? []);
  /** Whether the rules of these codecs leave the file as it is. */
  const allowed = (profile: DeviceProfile, codecs: string[], file: File) =>
    asked(profile, codecs, file).every((c) => meets(c, file));
  const videoConversion = (profile: DeviceProfile) =>
    profile.TranscodingProfiles?.find((p) => p.Type === "Video");
  const conversion = (options: Options) =>
    videoConversion(generateDeviceProfile(options));

  /** The file's own codec decides whether it plays as it is. */
  const plays = (codec: Codec, options: Options, file: File = {}) =>
    allowed(generateDeviceProfile(options), [codec], {
      ...FILES[codec],
      ...file,
    });
  /**
   * Every codec the server may convert to has its say on the picture of a file
   * converted for its sound alone: one size too small, and it is not copied.
   */
  const copiesPicture = (codec: Codec, options: Options, file: File = {}) =>
    allowed(
      generateDeviceProfile(options),
      conversion(options)?.VideoCodec?.split(",") ?? [],
      { ...FILES[codec], ...file },
    );

  /**
   * The size a picture is converted to. Jellyfin reads it from the rules of the
   * codecs it may convert to, never from those of the file's own codec.
   */
  const convertedSize = (
    codec: Codec,
    profile: DeviceProfile,
    [Width, Height]: number[],
    file: File = {},
  ) => {
    const target = videoConversion(profile);
    const limits = [
      ...asked(profile, target?.VideoCodec?.split(",") ?? [], {
        ...FILES[codec],
        ...file,
        Width,
        Height,
      }),
      ...(target?.Conditions ?? []),
    ];
    const most = (property: string) =>
      Math.min(
        ...limits
          .filter((c) => c.Property === property)
          .map((c) => Number(c.Value)),
      );
    const scale = Math.min(1, most("Width") / Width, most("Height") / Height);
    return [Width, Height].map((side) => Math.round(side * scale));
  };

  test("MPV claims the HEVC level the device reports", () => {
    expect(hevcLevel(device({}, 186))).toBe("186");
  });

  test.each([120, null])("MPV claims level 5.1 when told %s", (level) => {
    expect(hevcLevel(device({}, level))).toBe("153");
  });

  test("MPV claims level 5.1 when the device cannot be asked", () => {
    expect(hevcLevel({ decoders: null })).toBe("153");
  });

  const PLAYERS = [
    ["MPV", {}],
    ["ExoPlayer", { player: "exoplayer", platform: "android" }],
  ] satisfies [string, Options][];

  describe.each(PLAYERS)("8K with %s", (name, player) => {
    test("plays as before on a device that is mute", () => {
      const mute = { ...player, decoders: null };
      // MPV claimed HEVC level 5.1 to the server, ExoPlayer claims none.
      expect(plays("hevc", mute)).toBe(name === "ExoPlayer");
      for (const codec of ["av1", "vp9", "h264"] as const)
        expect(plays(codec, mute)).toBe(true);
    });

    test.each(ASKED)("%s follows its own decoder", (codec) => {
      const ALL = { hevc: 60, av1: 60, vp9: 60 };
      const only = { ...player, ...device({ [codec]: 30 }) };
      const allButIt = { ...player, ...device({ ...ALL, [codec]: 0 }) };
      expect(plays(codec, only)).toBe(true);
      expect(plays(codec, allButIt)).toBe(false);
    });

    test.each(ASKED)("%s too fast for its decoder is converted", (codec) => {
      const options = { ...player, ...device({ [codec]: 30 }) };
      expect(plays(codec, options, { VideoFramerate: 30 })).toBe(true);
      expect(plays(codec, options, { VideoFramerate: 59.94 })).toBe(false);
    });

    // Jellyfin compares the average rate of the file, unrounded: a phone's
    // recording at 30 can read 30.02.
    test.each([
      [24, [23.976, 24, 24.02], [24.5, 25, 29.97]],
      [30, [29.97, 30, 30.02], [30.5, 50, 59.94]],
      [60, [59.94, 60, 60.02], [60.5, 119.88, 120]],
    ])("a decoder that stops at %d fps in 8K", (max, played, converted) => {
      const options = { ...player, ...device({ hevc: max }) };
      const playsAt = (VideoFramerate: number) =>
        plays("hevc", options, { VideoFramerate });
      expect(played.filter(playsAt)).toEqual(played);
      expect(converted.filter(playsAt)).toEqual([]);
    });

    // Jellyfin hands its rules 0 for a file with no frame rate, 10.11 to 13.
    test.each(ASKED)(
      "%s with no frame rate is not taken as too fast",
      (codec) => {
        const noRate = { VideoFramerate: 0 };
        const size4k = { ...noRate, Width: 3840, Height: 2160 };
        const limited = { ...player, ...device({ [codec]: 30 }) };
        const stops = { ...player, ...device({}) };
        expect(plays(codec, limited, noRate)).toBe(true);
        expect(plays(codec, stops, noRate)).toBe(false);
        for (const options of [limited, stops])
          expect(plays(codec, options, size4k)).toBe(true);
      },
    );

    // Hardware rarely decodes it, a server's GPU included: a conversion there is
    // an error, where the player's software decodes the file.
    test("h264 plays as it is, whatever the device decodes", () => {
      expect(plays("h264", { ...player, ...device({}) })).toBe(true);
    });

    test.each(CODECS)("%s in 4K is left alone", (codec) => {
      const size = { Width: 4096, Height: 2160 };
      expect(plays(codec, { ...player, ...device({}) }, size)).toBe(true);
    });

    // Square, over-under and upright pictures: past 4K without being wider.
    const PAST_4K = [
      [3840, 3840],
      [3840, 4320],
      [4096, 4096],
      [2880, 5760],
      [2160, 7680],
      [4320, 7680],
      [5760, 5760],
    ];
    const IN_4K = [
      [2880, 2880],
      [2160, 3840],
      [2304, 4096],
      [4096, 2304],
    ];
    const playsAt =
      (codec: Codec, options: Options, file: File) =>
      ([Width, Height]: number[]) =>
        plays(codec, options, { ...file, Width, Height });

    // Jellyfin 12 gives no level when it could not read one.
    describe.each(["read", "unknown"])("%s level", (level) => {
      const unknown = level === "unknown" ? { VideoLevel: undefined } : {};

      test.each(ASKED)("%s past 4K follows the decoder, any shape", (codec) => {
        const stops = { ...player, ...device({}) };
        const decodes = { ...player, ...device({ [codec]: 30 }) };
        expect(PAST_4K.filter(playsAt(codec, stops, unknown))).toEqual([]);
        expect(PAST_4K.filter(playsAt(codec, decodes, unknown))).toEqual(
          PAST_4K,
        );
      });

      test.each(ASKED)("%s past 4K and too fast, any shape", (codec) => {
        const limited = { ...player, ...device({ [codec]: 30 }) };
        const at = (VideoFramerate: number) =>
          PAST_4K.filter(
            playsAt(codec, limited, { ...unknown, VideoFramerate }),
          );
        expect(at(30.02)).toEqual(PAST_4K);
        expect(at(0)).toEqual(PAST_4K);
        expect(at(30.5)).toEqual([]);
        expect(at(59.94)).toEqual([]);
      });

      test.each(ASKED)("%s a 4K decoder holds is left alone", (codec) => {
        const file = {
          ...(codec === "hevc" ? { VideoLevel: 153, ...unknown } : unknown),
          VideoFramerate: 59.94,
        };
        for (const max of [0, 30]) {
          const options = { ...player, ...device({ [codec]: max }) };
          expect(IN_4K.filter(playsAt(codec, options, file))).toEqual(IN_4K);
        }
      });
    });

    // At 3840 a side, a square has more pixels than a 4K decoder takes.
    describe.each(["av1", "vp9"] as const)("%s converted", (codec) => {
      const SIZES = [
        [
          [3840, 3840],
          [2304, 2304],
        ],
        [
          [3840, 4320],
          [2304, 2592],
        ],
        [
          [4320, 5760],
          [2304, 3072],
        ],
        [
          [5760, 4320],
          [3072, 2304],
        ],
        [
          [4320, 3240],
          [3072, 2304],
        ],
        [
          [5760, 5760],
          [2304, 2304],
        ],
        [
          [7680, 7680],
          [2304, 2304],
        ],
        // These fit at 3840: a smaller picture would lose detail for nothing.
        [
          [4320, 7680],
          [2160, 3840],
        ],
        [
          [7680, 4320],
          [3840, 2160],
        ],
        [
          [7680, 3840],
          [3840, 1920],
        ],
      ];
      const converted = (options: Options, file: File = {}) =>
        SIZES.map(([size]) => [
          size,
          convertedSize(
            codec,
            generateDeviceProfile({
              ...player,
              ...options,
              supportsAv1Transcode: false,
            }),
            size,
            file,
          ),
        ]);

      test("fits a 4K decoder, any shape", () => {
        expect(converted(device({}))).toEqual(SIZES);
      });

      test("fits it too when only the frame rate is too much", () => {
        const limited = device({ [codec]: 30 });
        expect(converted(limited, { VideoFramerate: 59.94 })).toEqual(SIZES);
      });

      test("fits it too when the device decodes the others in 8K", () => {
        const others = device({ hevc: 60, av1: 60, vp9: 60, [codec]: 0 });
        expect(converted(others)).toEqual(SIZES);
      });
    });

    // On a device that decodes it in 8K, for its bitrate or its sound. For the
    // sound alone, 10.11 leaves out the size the conversion itself asks for.
    test.each(["av1", "vp9"] as const)(
      "%s is held whenever it cannot be copied",
      (codec) => {
        const decodes = generateDeviceProfile({
          ...player,
          ...device({ [codec]: 60 }),
          supportsAv1Transcode: false,
        });
        expect(convertedSize(codec, decodes, [3840, 3840])).toEqual([
          2304, 2304,
        ]);
        expect(
          asked(decodes, ["h264", "hevc"], FILES[codec]).map(
            (c) => `${c.Property} ${c.Value}`,
          ),
        ).toEqual(expect.arrayContaining(["Width 3840", "Height 2304"]));
      },
    );

    test("a converted HEVC or H.264 picture keeps the size it had", () => {
      const stops = generateDeviceProfile({
        ...player,
        ...device({}),
        supportsAv1Transcode: false,
      });
      expect(convertedSize("hevc", stops, [3840, 4320])).toEqual([2048, 2304]);
      expect(convertedSize("hevc", stops, [4320, 7680])).toEqual([1296, 2304]);
      expect(convertedSize("h264", stops, [3840, 4320])).toEqual([3413, 3840]);
      expect(convertedSize("h264", stops, [4320, 7680])).toEqual([2160, 3840]);
    });

    // The level says what the size alone does not: 4:3 is past 4K by a little.
    test("an HEVC level past 4K is trusted, except upright", () => {
      const stops = { ...player, ...device({}) };
      const past = { VideoLevel: 183 };
      expect(playsAt("hevc", stops, past)([3840, 2880])).toBe(false);
      expect(playsAt("hevc", stops, past)([2160, 3840])).toBe(true);
    });

    test("a square H.264 picture is copied when only its sound is converted", () => {
      const square = { Width: 3840, Height: 3840, VideoFramerate: 59.94 };
      for (const max of [0, 30]) {
        const options = {
          ...player,
          ...device({ hevc: max, av1: max, vp9: max }),
          supportsAv1Transcode: true,
        };
        expect(copiesPicture("h264", options, square)).toBe(true);
      }
    });

    // A server without a GPU makes 8K H.264 at a frame or two a second. Jellyfin
    // reads this when the picture or the bitrate is why it converts.
    test("a converted picture is held to 4K, even for a device that takes 8K", () => {
      const options = { ...player, ...device({ hevc: 60, av1: 60, vp9: 60 }) };
      expect(
        conversion(options)?.Conditions?.map(
          (c) => `${c.Property} ${c.Condition} ${c.Value}`,
        ),
      ).toEqual(["Width LessThanEqual 3840", "Height LessThanEqual 3840"]);
    });

    test("a picture is copied when only the sound is converted", () => {
      expect(
        copiesPicture("hevc", { ...player, ...device({ hevc: 60 }) }),
      ).toBe(true);
      expect(copiesPicture("h264", { ...player, ...device({}) })).toBe(true);
    });
  });

  test("an AV1 picture is copied too when only its sound is converted", () => {
    const options = { ...device({ av1: 60 }), supportsAv1Transcode: true };
    for (const size of [{}, { Width: 3840, Height: 4320 }])
      expect(copiesPicture("av1", options, size)).toBe(true);
  });

  // Jellyfin gives a level of 0, -99 or none when it could not read one.
  test.each([180, 0, -99, undefined])(
    "a square HEVC picture of level %s follows the HEVC decoder alone",
    (VideoLevel) => {
      const square = { Width: 3840, Height: 3840, VideoLevel };
      const decodes = { ...device({ hevc: 60 }), supportsAv1Transcode: false };
      expect(plays("hevc", decodes, square)).toBe(true);
      expect(copiesPicture("hevc", decodes, square)).toBe(true);
    },
  );

  // It takes no option for the decoders: they come from the device.
  test("a download converts a square to the size a stream does", () => {
    const asked = [
      jest
        .spyOn(codecSupport, "videoDecoders")
        .mockReturnValue(device({}).decoders),
      jest.spyOn(codecSupport, "supportsAv1Transcode").mockReturnValue(false),
    ];
    const profile = generateDownloadProfile();
    for (const spy of asked) spy.mockRestore();
    expect(convertedSize("vp9", profile, [3840, 3840])).toEqual([2304, 2304]);
    expect(convertedSize("av1", profile, [3840, 4320])).toEqual([2304, 2592]);
  });
});
