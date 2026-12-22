import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { DEFAULT_MPV_HWDEC_MODE, MAX_4K_WIDTH } from "@/constants/Playback";
import type { MpvHwdecMode } from "@/utils/atoms/settings";

/** How mpv gets decoded frames to the screen, on an Android phone. */
export type MpvHwdec = "copy" | "direct";

/**
 * What the setting comes to for one picture. Automatic goes direct past 4K only:
 * that is where copying each frame weighs, and direct decoding brings HDR down to
 * 8 bits. The longest side counts, as an 8K file can be shot upright. A converted
 * stream is held to 4K, whatever the size of its file.
 */
export const resolveMpvHwdec = (
  mode: MpvHwdecMode | undefined,
  picture: {
    width?: number | null;
    height?: number | null;
    transcoding: boolean;
  },
): MpvHwdec => {
  const wanted = mode ?? DEFAULT_MPV_HWDEC_MODE;
  if (wanted !== "auto") return wanted;
  const longestSide = Math.max(picture.width ?? 0, picture.height ?? 0);
  return !picture.transcoding && longestSide > MAX_4K_WIDTH ? "direct" : "copy";
};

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
    transcoding,
  });
};
