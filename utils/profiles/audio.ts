import type { DeviceProfile } from "@jellyfin/sdk/lib/generated-client/models";
import MediaTypes from "../../constants/MediaTypes";

export interface AudioProfileOptions {
  /** Bits per second; the server transcodes a file above it. */
  maxBitrate?: number;
}

/** No limit of our own: what the track player profile allowed. */
const UNLIMITED_AUDIO_BITRATE = 320_000_000;

/**
 * The device profile of the audio engine. mpv reads every audio container and
 * codec the server serves, Ogg on the iPhone included, so a direct play
 * profile with no container and no codec list accepts them all; the server
 * transcodes only when a file goes over the bitrate limit.
 */
export const generateAudioProfile = (
  options: AudioProfileOptions = {},
): DeviceProfile => {
  const maxBitrate = options.maxBitrate ?? UNLIMITED_AUDIO_BITRATE;
  return {
    Name: "Streamyfin Audio",
    MaxStaticBitrate: maxBitrate,
    MaxStreamingBitrate: maxBitrate,
    DirectPlayProfiles: [{ Type: MediaTypes.Audio }],
    CodecProfiles: [],
    TranscodingProfiles: [
      {
        Type: MediaTypes.Audio,
        Context: "Streaming",
        Protocol: "http",
        Container: "mp3",
        AudioCodec: "mp3",
        MaxAudioChannels: "2",
      },
    ],
    SubtitleProfiles: [],
  };
};
