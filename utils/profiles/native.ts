/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import type {
  CodecProfile,
  DeviceProfile,
  ProfileCondition,
} from "@jellyfin/sdk/lib/generated-client/models";
import { Platform } from "react-native";
import {
  CONVERTED_8K_SIZE,
  FRAME_RATE_MARGIN,
  MAX_4K_HEIGHT,
  MAX_4K_HEVC_LEVEL,
  MAX_4K_SQUARE,
  MAX_4K_WIDTH,
  MAX_AV1_LEVEL,
  MIN_HEVC_LEVEL,
  MPV_PCM_AUDIO_CODECS,
  UPRIGHT_8K_WIDTH,
} from "@/constants/Playback";
import MediaTypes from "../../constants/MediaTypes";
import {
  supportsAv1HardwareDecode,
  supportsAv1Transcode,
  supportsDolbyVisionHardwareDecode,
  type VideoDecoders,
  videoDecoders,
} from "./codecSupport";
import { getSubtitleProfiles } from "./subtitles";

export type PlatformType = "ios" | "android";
export type PlayerType = "mpv" | "exoplayer";
export type AudioTranscodeModeType = "auto" | "stereo" | "5.1" | "passthrough";

export interface ProfileOptions {
  /** Target platform */
  platform?: PlatformType;
  /** Video player being used */
  player?: PlayerType;
  /** Audio transcoding mode */
  audioMode?: AudioTranscodeModeType;
  /**
   * Whether the device can decode AV1 in hardware. Defaults to probing the
   * device (see `./codecSupport`); pass explicitly only for tests.
   */
  supportsAv1?: boolean;
  /**
   * Whether Jellyfin may transcode to AV1, over MP4 segments. Defaults to the
   * hardware decoder probe (see `./codecSupport`); pass explicitly only for
   * tests.
   */
  supportsAv1Transcode?: boolean;
  /**
   * Whether the device ships a DV hardware decoder whose `video/dolby-vision`
   * capabilities accept a Profile 5 MediaFormat (not merely advertising the
   * MIME). Defaults to probing the device (see `./codecSupport`); pass
   * explicitly only for tests.
   */
  supportsDolbyVision?: boolean;
  /**
   * What the device decodes in hardware, null when it cannot say. Defaults to
   * probing the device (see `./codecSupport`); pass explicitly only for tests.
   */
  decoders?: VideoDecoders | null;
}

/**
 * Audio direct play profiles for standalone audio items in MPV player.
 * These define which audio file formats can be played directly without transcoding.
 */
const getAudioDirectPlayProfile = (platform: PlatformType) => {
  if (platform === "ios") {
    // iOS audio formats supported by MPV
    return {
      Type: MediaTypes.Audio,
      Container: "mp3,m4a,aac,flac,alac,wav,aiff,caf",
      AudioCodec: "mp3,aac,alac,flac,opus,pcm",
    };
  }

  // Android audio formats supported by MPV
  return {
    Type: MediaTypes.Audio,
    Container: "mp3,m4a,aac,ogg,flac,wav,webm,mka",
    AudioCodec: "mp3,aac,flac,vorbis,opus,pcm",
  };
};

/**
 * Audio codec profiles for standalone audio items in MPV player.
 * These define codec constraints for audio file playback.
 */
const getAudioCodecProfile = (platform: PlatformType) => {
  if (platform === "ios") {
    // iOS audio codec constraints for MPV
    return {
      Type: MediaTypes.Audio,
      Codec: "aac,ac3,eac3,mp3,flac,alac,opus,pcm",
    };
  }

  // Android audio codec constraints for MPV
  return {
    Type: MediaTypes.Audio,
    Codec: "aac,ac3,eac3,mp3,flac,vorbis,opus,pcm",
  };
};

/**
 * Resolves the MaxAudioChannels string for a given audio transcoding mode.
 * Used by both the MPV and ExoPlayer profile branches — the channel-cap
 * rule is player-agnostic (the player decodes; the cap just tells the
 * server when to transcode down).
 */
const maxChannelsForMode = (audioMode: AudioTranscodeModeType): string => {
  switch (audioMode) {
    case "stereo":
      return "2";
    case "5.1":
      return "6";
    case "passthrough":
      return "8";
    default:
      // Auto: default to 5.1 (6 channels)
      return "6";
  }
};

/**
 * Gets the video audio codec configuration based on platform and audio mode.
 *
 * MPV (via FFmpeg) can decode all audio codecs including TrueHD and DTS-HD MA.
 * The audioMode setting only controls the maximum channel count - MPV will
 * decode and downmix as needed.
 */
const getVideoAudioCodecs = (
  platform: PlatformType,
  audioMode: AudioTranscodeModeType,
): { directPlayCodec: string; maxAudioChannels: string } => {
  // Base codecs
  const baseCodecs = [
    "aac,mp3,flac,opus,vorbis",
    ...MPV_PCM_AUDIO_CODECS,
  ].join();

  // Surround codecs
  const surroundCodecs = "ac3,eac3,dts";

  // Lossless HD codecs - MPV decodes these and downmixes as needed
  const losslessHdCodecs = "truehd";

  // Platform-specific codecs
  const platformCodecs = platform === "ios" ? "alac,wma" : "wma";

  // MPV can decode all codecs - only channel count varies by mode
  const allCodecs = `${baseCodecs},${surroundCodecs},${losslessHdCodecs},${platformCodecs}`;

  return {
    directPlayCodec: allCodecs,
    maxAudioChannels: maxChannelsForMode(audioMode),
  };
};

/**
 * ExoPlayer (Media3 1.10.1) direct-play profile for Android TV.
 *
 * Codec set aligned with Media3's documented supported-formats list:
 *   - Video: H.263, H.264, H.265, VP8, VP9, AV1
 *   - Audio: Vorbis, Opus, FLAC, ALAC, PCM, MP3, AAC, AC-3, E-AC-3, DTS,
 *     DTS-HD, TrueHD
 *
 * Hardware decode (MediaCodec) handles whatever the device ships with;
 * the rest fall through to FFmpeg software decode via the Jellyfin-published
 * `org.jellyfin.media3:media3-ffmpeg-decoder` extension wired up with
 * `DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER` (see
 * ExoPlayerView.kt:ensurePlayer).
 *
 * Cross-checked against the reference-device probe in
 * docs/research/hdr-dv-atmos-tv-plan.md (Amlogic Android 14 TV; HDMI sink
 * accepts AC3/EAC3 as bitstream and multichannel PCM up to 7.1 @ 192 kHz,
 * so software-decoded DTS/DTS-HD/TrueHD reach the sink as PCM).
 *
 * Dolby Vision: when the device has no decoder that accepts a DV Profile 5
 * MediaFormat (some decoders advertise `video/dolby-vision` only for Profiles
 * 7/8 base-layer handling), a CodecProfile uses `NotEquals VideoRangeType
 * DOVI`, which in Jellyfin's
 * semantics blocks ONLY pure Profile 5 (IPTPQc2 — the stream that renders
 * purple/green without a DV-aware decoder). DV Profiles 7/8 with HDR10 or
 * SDR base layers (Jellyfin reports these as `DOVIWithHDR10`,
 * `DOVIWithHDR10Plus`, `DOVIWithEL`) are NOT blocked — Media3 1.9.1+
 * correctly falls back to the AVC/HEVC base layer. When the device DOES
 * ship a DV-capable decoder (probed via `./codecSupport`), the gate is
 * dropped entirely so Profile 5 also direct plays and the DV-aware
 * hardware renders real Dolby Vision.
 *
 * Containers limited to Media3's bundled extractors. FLV is intentionally
 * absent — Media3 has no FLV extractor (MPV claims it via FFmpeg).
 */
const getExoPlayerDirectPlayProfile = () => {
  const audioCodecs =
    "vorbis,opus,flac,alac,pcm,mp3,aac,ac3,eac3,dts,dtshd,truehd";

  return {
    video: {
      Type: MediaTypes.Video,
      Container: "mp4,mkv,webm,ts,mpegts,mov",
      VideoCodec: "h263,h264,hevc,vp8,vp9,av1",
      AudioCodec: audioCodecs,
    },
    audio: {
      Type: MediaTypes.Audio,
      Container: "mp3,m4a,aac,ogg,flac,wav,webm,mka",
      AudioCodec: "vorbis,opus,flac,alac,pcm,mp3,aac",
    },
  };
};

/**
 * Video codecs the MPV player can direct play, minus anything this device has
 * no viable decode path for.
 *
 * AV1 is conditional: without a hardware decoder mpv falls back to dav1d
 * software decode, and on tvOS the resulting 10-bit planar frames stall
 * `vo_avfoundation` before they reach the display layer — the player hangs
 * rather than erroring. Dropping `av1` from the profile makes Jellyfin transcode
 * to H.264/HEVC for those devices instead of handing over a stream they cannot
 * show. Devices that do have the decoder (recent iPhones) are unaffected.
 */
const getMpvVideoCodecs = (supportsAv1: boolean) => {
  const codecProfileCodecs = [
    "h264",
    "mpeg4",
    "divx",
    "xvid",
    "wmv",
    "vc1",
    "vp8",
    "vp9",
  ];
  const directPlayCodecs = [
    "h264",
    "hevc",
    "mpeg4",
    "divx",
    "xvid",
    "wmv",
    "vc1",
    "vp8",
    "vp9",
  ];

  if (supportsAv1) {
    codecProfileCodecs.push("av1");
    directPlayCodecs.push("av1");
  }

  // Container-ish entries Jellyfin also matches on, kept at the tail as before
  directPlayCodecs.push("avi", "mpeg", "mpeg2video");

  return {
    codecProfile: codecProfileCodecs.join(","),
    directPlay: directPlayCodecs.join(","),
  };
};

const atMost = (
  Property: ProfileCondition["Property"],
  value: number,
): ProfileCondition => ({
  Condition: "LessThanEqual",
  Property,
  Value: String(value),
  IsRequired: false,
});

const atLeast = (
  Property: ProfileCondition["Property"],
  value: number,
  IsRequired = true,
): ProfileCondition => ({
  Condition: "GreaterThanEqual",
  Property,
  Value: String(value),
  IsRequired,
});

/** For whole numbers, as Jellyfin has no strict comparison. */
const moreThan = (
  Property: ProfileCondition["Property"],
  value: number,
  IsRequired = true,
): ProfileCondition => atLeast(Property, value + 1, IsRequired);

/**
 * The size an 8K picture is converted to. On a conversion, Jellyfin applies it
 * when the picture or the bitrate is the reason, and leaves out a file whose
 * sound alone is converted: its picture is copied, which a size would prevent.
 * Without it, a server with no GPU converts to 8K, a frame or two a second.
 */
const HELD_TO_4K = [
  atMost("Width", CONVERTED_8K_SIZE),
  atMost("Height", CONVERTED_8K_SIZE),
];

/** Keeps a rule to the files past the rate the device decodes 8K at: all, at 0. */
const tooFast = (maxFrameRate: number): ProfileCondition[] =>
  maxFrameRate > 0
    ? [atLeast("VideoFramerate", maxFrameRate + FRAME_RATE_MARGIN)]
    : [];

/** With both sides past it, a picture can have more pixels than 4K at 3840 a side. */
const PAST_4K_SQUARE = [
  moreThan("Width", MAX_4K_SQUARE),
  moreThan("Height", MAX_4K_SQUARE),
];

/**
 * Has the 8K files of a codec converted, past the frame rate the device decodes
 * them at, or all of them at 0. The rule is on the size, not the level: a
 * decoder can report a level that covers 8K and still stop at 4K. A picture
 * taller than 4K is wide counts too, and a square with more pixels.
 *
 * Jellyfin gives its rules a rate of 0 for a file that has none, so such a file
 * plays as it is where the device decodes 8K at some rate.
 */
const limit8k = (
  codec: string,
  maxFrameRate: number,
  ...levels: ProfileCondition[]
): CodecProfile[] => {
  const convert = (
    sizes: ProfileCondition[],
    Conditions = HELD_TO_4K,
  ): CodecProfile => ({
    Type: MediaTypes.Video,
    Codec: codec,
    ApplyConditions: [...sizes, ...tooFast(maxFrameRate), ...levels],
    Conditions,
  });
  return [
    convert([moreThan("Width", MAX_4K_WIDTH)]),
    convert([moreThan("Height", MAX_4K_WIDTH)]),
    convert(PAST_4K_SQUARE, [atMost("Height", MAX_4K_HEIGHT)]),
  ];
};

/**
 * The files of a codec, told apart in the rules of another. An HEVC file is in
 * neither, even at the 0 or -99 Jellyfin gives a level it could not read.
 */
const ONLY_AV1 = [
  atLeast("VideoLevel", 1),
  atMost("VideoLevel", MAX_AV1_LEVEL),
];
const ONLY_VP9: ProfileCondition[] = [
  {
    Condition: "EqualsAny",
    Property: "VideoProfile",
    Value: "Profile 0|Profile 1|Profile 2|Profile 3",
    IsRequired: true,
  },
];

/**
 * Holds the short side of a picture close to a square when it is converted.
 * Jellyfin takes that size from the rules of the codecs it converts to, never
 * from the file's own: these are rules of HEVC, for the files of another codec.
 * The frame rate leaves alone a picture the device decodes, where it is copied.
 */
const holdSquare = (
  files: ProfileCondition[],
  maxFrameRate: number,
): CodecProfile[] => {
  const hold = (
    side: "Width" | "Height",
    ...sizes: ProfileCondition[]
  ): CodecProfile => ({
    Type: MediaTypes.Video,
    Codec: "hevc,h265",
    ApplyConditions: [
      ...PAST_4K_SQUARE,
      ...sizes,
      ...tooFast(maxFrameRate),
      ...files,
    ],
    // 10.11 has no other limit when the sound alone is why it converts.
    Conditions: [...HELD_TO_4K, atMost(side, MAX_4K_HEIGHT)],
  });
  // Upright 8K, at most this wide, fits at 2160x3840: only its width is held.
  return [
    hold(
      "Width",
      atMost("Width", UPRIGHT_8K_WIDTH),
      moreThan("Height", CONVERTED_8K_SIZE),
    ),
    hold("Height", moreThan("Width", UPRIGHT_8K_WIDTH)),
    hold("Height", atMost("Height", CONVERTED_8K_SIZE)),
  ];
};

/**
 * Which 8K files the device cannot play as they are. Jellyfin also reads the
 * rules of HEVC and AV1 for any file it may convert to them: the level keeps each
 * to its own files, so that another's picture can still be copied.
 *
 * H.264 has no rule: hardware rarely decodes it in 8K, a server's GPU included,
 * and there the conversion fails, where the player's software decodes the file.
 */
const get8kLimits = (
  decoders: VideoDecoders | null,
  copiesAv1 = false,
): CodecProfile[] => {
  if (!decoders) return [];
  const { hevc, av1, vp9 } = decoders.max8kFrameRate;
  const past4kLevel = moreThan("VideoLevel", MAX_4K_HEVC_LEVEL, false);
  return [
    ...limit8k("hevc,h265", hevc, past4kLevel),
    ...limit8k("av1", av1, atMost("VideoLevel", MAX_AV1_LEVEL)),
    ...limit8k("vp9", vp9),
    ...holdSquare(ONLY_AV1, copiesAv1 ? av1 : 0),
    ...holdSquare(ONLY_VP9, 0), // Never copied: Jellyfin converts to no VP9.
    // A known level tells the pictures just past 4K, which their size does not.
    // The level the device reports lets them through, where 5.1 used to stop them.
    ...(hevc > 0
      ? []
      : [
          {
            Type: MediaTypes.Video,
            Codec: "hevc,h265",
            ApplyConditions: [
              moreThan("Width", MAX_4K_HEIGHT),
              moreThan("VideoLevel", MAX_4K_HEVC_LEVEL),
            ],
            Conditions: [atMost("Height", MAX_4K_HEIGHT)],
          },
        ]),
  ];
};

/**
 * Generates a device profile for Jellyfin playback.
 */
export const generateDeviceProfile = (options: ProfileOptions = {}) => {
  const platform = (options.platform || Platform.OS) as PlatformType;
  const audioMode = options.audioMode || "auto";
  const player = options.player || "mpv";
  const supportsAv1 = options.supportsAv1 ?? supportsAv1HardwareDecode();
  const av1Transcode = options.supportsAv1Transcode ?? supportsAv1Transcode();
  const supportsDolbyVision =
    options.supportsDolbyVision ?? supportsDolbyVisionHardwareDecode();
  const decoders =
    options.decoders === undefined ? videoDecoders() : options.decoders;

  // ExoPlayer branch — Media3 capabilities on Android TV.
  if (player === "exoplayer" && platform === "android") {
    const exoDirect = getExoPlayerDirectPlayProfile();

    return {
      Name: "1. ExoPlayer",
      MaxStaticBitrate: 999_999_999,
      MaxStreamingBitrate: 999_999_999,
      CodecProfiles: [
        {
          Type: MediaTypes.Video,
          Codec: "h263,h264,vp8,vp9,av1",
        },
        // DV gate is conditional on a device-side decoder probe. On
        // uncertified devices (no decoder accepting a Profile 5 MediaFormat),
        // pure DV Profile 5 renders purple/green, so the NotEquals blocks it and the
        // server transcodes. On DV-certified hardware the SoC's HEVC decoder
        // is DV-aware: direct-playing Profile 5 lets it render real Dolby
        // Vision (Profiles 7/8 already direct play everywhere via base-layer
        // fallback). See getExoPlayerDirectPlayProfile doc above.
        ...(supportsDolbyVision
          ? []
          : ([
              {
                Type: MediaTypes.Video,
                Codec: "hevc,h265",
                Conditions: [
                  {
                    Condition: "NotEquals",
                    Property: "VideoRangeType",
                    // Blocks ONLY pure DV Profile 5 (IPTPQc2).
                    Value: "DOVI",
                    IsRequired: true,
                  },
                ],
              },
            ] as NonNullable<DeviceProfile["CodecProfiles"]>)),
        ...get8kLimits(decoders),
        {
          Type: MediaTypes.Audio,
          Codec: "vorbis,opus,flac,alac,pcm,mp3,aac,ac3,eac3,dts,dtshd,truehd",
        },
      ],
      DirectPlayProfiles: [exoDirect.video, exoDirect.audio],
      TranscodingProfiles: [
        {
          Type: MediaTypes.Video,
          Context: "Streaming",
          Protocol: "hls",
          Container: "ts",
          VideoCodec: "h264,hevc",
          AudioCodec: "aac,mp3,ac3",
          MaxAudioChannels: maxChannelsForMode(audioMode),
          Conditions: HELD_TO_4K,
        },
        // Audio fallback for standalone audio items that can't direct play.
        // Mirrors the MPV profile. MP3 over HTTP is well within Media3's
        // bundled-extractor support; without a Type: Audio transcode target
        // the server has nothing to fall back to for audio outside the
        // DirectPlay audio list.
        {
          Type: MediaTypes.Audio,
          Context: "Streaming",
          Protocol: "http",
          Container: "mp3",
          AudioCodec: "mp3",
          MaxAudioChannels: "2",
        },
      ],
      // Text-only subtitles for direct play. PGS delivered as Encode
      // (burn-in) because Media3's PGS support is inconsistent.
      SubtitleProfiles: getSubtitleProfiles({ target: "exoplayer" }),
    } satisfies DeviceProfile;
  }

  const { directPlayCodec, maxAudioChannels } = getVideoAudioCodecs(
    platform,
    audioMode,
  );
  const videoCodecs = getMpvVideoCodecs(supportsAv1);
  const hevcLevel = Math.max(MIN_HEVC_LEVEL, decoders?.hevcLevel ?? 0);

  /**
   * Device profile for MPV player
   */
  const profile = {
    Name: "1. MPV",
    MaxStaticBitrate: 999_999_999,
    MaxStreamingBitrate: 999_999_999,
    CodecProfiles: [
      {
        Type: MediaTypes.Video,
        Codec: videoCodecs.codecProfile,
      },
      {
        Type: MediaTypes.Video,
        Codec: "hevc,h265",
        Conditions: [
          {
            Condition: "LessThanEqual",
            Property: "VideoLevel",
            Value: String(hevcLevel),
            IsRequired: false,
          },
          {
            Condition: "NotEquals",
            Property: "VideoRangeType",
            Value: "DOVI", //no dolby vision at all
            IsRequired: true,
          },
        ],
      },
      ...get8kLimits(decoders, av1Transcode),
      getAudioCodecProfile(platform),
    ],
    DirectPlayProfiles: [
      {
        Type: MediaTypes.Video,
        // "hls" stays for Jellyfin 10.11, where it is what lets a Live TV
        // channel that is itself an HLS manifest direct play. Jellyfin 12
        // never direct plays a manifest and ignores the entry
        // (jellyfin/jellyfin#17768).
        Container: "mp4,mkv,avi,mov,flv,ts,m2ts,webm,ogv,3gp,hls",
        VideoCodec: videoCodecs.directPlay,
        AudioCodec: directPlayCodec,
      },
      getAudioDirectPlayProfile(platform),
    ],
    TranscodingProfiles: [
      {
        Type: MediaTypes.Video,
        Context: "Streaming",
        Protocol: "hls",
        // AV1 in HLS has to travel in fragmented MP4 segments.
        Container: av1Transcode ? "mp4" : "ts",
        VideoCodec: av1Transcode ? "av1,h264,hevc" : "h264,hevc",
        AudioCodec: "aac,mp3,ac3,dts",
        MaxAudioChannels: maxAudioChannels,
        Conditions: HELD_TO_4K,
      },
      {
        Type: MediaTypes.Audio,
        Context: "Streaming",
        Protocol: "http",
        Container: "mp3",
        AudioCodec: "mp3",
        MaxAudioChannels: "2",
      },
    ],
    SubtitleProfiles: getSubtitleProfiles({ target: "mpv" }),
  } satisfies DeviceProfile;

  return profile;
};
