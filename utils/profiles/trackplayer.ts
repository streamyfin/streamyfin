/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import type {
  CodecProfile,
  DeviceProfile,
  DirectPlayProfile,
} from "@jellyfin/sdk/lib/generated-client/models";
import { Platform } from "react-native";
import MediaTypes from "../../constants/MediaTypes";
import type { PlatformType } from "./native";
import { getSubtitleProfiles } from "./subtitles";

export interface TrackPlayerProfileOptions {
  /** Target platform */
  platform?: PlatformType;
  /**
   * For a book's parts, which play at the book's own speed: AVPlayer plays a
   * progressive mp3 transcode at 1x only, with no length and nothing to seek
   * in, so iOS asks for HLS instead.
   */
  audiobook?: boolean;
}

/**
 * Audio direct play profiles for react-native-track-player.
 * iOS uses AVPlayer, Android uses ExoPlayer - each has different codec support.
 */
const getDirectPlayProfile = (platform: PlatformType): DirectPlayProfile => {
  if (platform === "ios") {
    // iOS AVPlayer supported formats. m4b is an MP4 audiobook: left out, the
    // server transcoded a whole book to mp3, which cannot seek ahead.
    return {
      Type: MediaTypes.Audio,
      Container: "mp3,m4a,m4b,aac,flac,alac,wav,aiff,caf",
      AudioCodec: "mp3,aac,alac,flac,opus,pcm",
    };
  }

  // Android ExoPlayer supported formats
  return {
    Type: MediaTypes.Audio,
    Container: "mp3,m4a,m4b,aac,ogg,flac,wav,webm,mka",
    AudioCodec: "mp3,aac,flac,vorbis,opus,pcm",
  };
};

/**
 * Audio codec profiles for react-native-track-player.
 */
const getCodecProfile = (platform: PlatformType): CodecProfile => {
  if (platform === "ios") {
    // iOS AVPlayer codec constraints
    return {
      Type: MediaTypes.Audio,
      Codec: "aac,ac3,eac3,mp3,flac,alac,opus,pcm",
    };
  }

  // Android ExoPlayer codec constraints
  return {
    Type: MediaTypes.Audio,
    Codec: "aac,ac3,eac3,mp3,flac,vorbis,opus,pcm",
  };
};

/**
 * Generates a device profile for music playback via react-native-track-player.
 *
 * This profile is specifically for standalone audio playback using:
 * - AVPlayer on iOS
 * - ExoPlayer on Android
 */
export const generateTrackPlayerProfile = (
  options: TrackPlayerProfileOptions = {},
): DeviceProfile => {
  const platform = (options.platform || Platform.OS) as PlatformType;

  return {
    Name: "Track Player",
    MaxStaticBitrate: 320_000_000,
    MaxStreamingBitrate: 320_000_000,
    CodecProfiles: [getCodecProfile(platform)],
    DirectPlayProfiles: [getDirectPlayProfile(platform)],
    TranscodingProfiles: [
      options.audiobook && platform === "ios"
        ? {
            Type: MediaTypes.Audio,
            Context: "Streaming",
            Protocol: "hls",
            Container: "mp4",
            AudioCodec: "aac",
            MaxAudioChannels: "2",
            MinSegments: 1,
            BreakOnNonKeyFrames: true,
          }
        : {
            Type: MediaTypes.Audio,
            Context: "Streaming",
            Protocol: "http",
            Container: "mp3",
            AudioCodec: "mp3",
            MaxAudioChannels: "2",
          },
    ],
    SubtitleProfiles: getSubtitleProfiles({ target: "music" }),
  };
};

/** The profile a book's parts are streamed with. */
export const audiobookTrackPlayerProfile = generateTrackPlayerProfile({
  audiobook: true,
});

// Default export for convenience
export default generateTrackPlayerProfile();
