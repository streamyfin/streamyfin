import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { DEFAULT_MPV_HWDEC_MODE, MAX_4K_WIDTH } from "@/constants/Playback";
import type { MpvHwdecMode } from "@/utils/atoms/settings";

/** How mpv gets decoded frames to the screen, on an Android phone. */
export type MpvHwdec = "copy" | "direct";

/**
 * What the setting comes to for one picture. Automatic goes direct past 4K only:
 * that is where copying each frame weighs, and direct decoding brings HDR down to
 * 8 bits. The longest side counts, as an 8K file can be shot upright.
 */
export const resolveMpvHwdec = (
  mode: MpvHwdecMode | undefined,
  picture: {
    width?: number | null;
    height?: number | null;
    /** The server reduces it, whatever the size of its file. */
    heldTo4k: boolean;
  },
): MpvHwdec => {
  const wanted = mode ?? DEFAULT_MPV_HWDEC_MODE;
  if (wanted !== "auto") return wanted;
  const longestSide = Math.max(picture.width ?? 0, picture.height ?? 0);
  return !picture.heldTo4k && longestSide > MAX_4K_WIDTH ? "direct" : "copy";
};

/**
 * Whether a converted stream or download has its picture reduced. Jellyfin puts
 * the profile's size limit in the address when it converts the picture, and
 * leaves it out when it copies it and converts the sound alone. With no address
 * to read, the picture counts as reduced.
 */
const isReduced = ({ TranscodingUrl }: MediaSourceInfo) =>
  !TranscodingUrl ||
  new URLSearchParams(TranscodingUrl.split("?")[1]).has("MaxWidth");

/** `resolveMpvHwdec` for the video of a media source. */
export const mpvHwdecFor = (
  mode: MpvHwdecMode | undefined,
  mediaSource: MediaSourceInfo | null | undefined,
  transcoding: boolean,
): MpvHwdec => {
  const video = mediaSource?.MediaStreams?.find((s) => s.Type === "Video");
  return resolveMpvHwdec(mode, {
    width: video?.Width,
    height: video?.Height,
    heldTo4k: transcoding && !!mediaSource && isReduced(mediaSource),
  });
};
