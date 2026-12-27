/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import type {
  NativePlayerSubtitleStyle,
  SubtitleStyleConfig,
} from "../../modules/mpv-player";
import type { Settings } from "../atoms/settings";

const normalizedColor = (color?: string) => (color ?? "#FFFFFF").toUpperCase();

export const hasCustomSubtitleStyle = (settings: Settings): boolean =>
  (settings.subtitleBackground ?? false) ||
  Math.abs((settings.subtitleSize ?? 1) - 1) > 0.001 ||
  (settings.subtitleFont ?? "System") !== "System" ||
  normalizedColor(settings.subtitleColor) !== "#FFFFFF" ||
  (settings.subtitleMarginY ?? 25) !== 25 ||
  (settings.subtitleAlignX ?? "center") !== "center" ||
  (settings.subtitleAlignY ?? "bottom") !== "bottom";

export interface SubtitleStyleTarget {
  setSubtitleScale?: (scale: number) => Promise<void>;
  setSubtitleMarginY?: (margin: number) => Promise<void>;
  setSubtitleAlignX?: (align: "left" | "center" | "right") => Promise<void>;
  setSubtitleAlignY?: (align: "top" | "center" | "bottom") => Promise<void>;
  setSubtitleStyle?: (style: SubtitleStyleConfig) => Promise<void>;
  setSubtitleAssOverride?: (mode: "no" | "force" | "strip") => Promise<void>;
}

/**
 * Whether the text files next to the stream are the MP4's own tracks. The server
 * hands MOV_TEXT over as SubRip in which every line names the track's font size
 * and corner. The size is in lines of the video, SubRip's in 288ths of the
 * picture, so the text comes out several times too big: mpv has to leave both
 * out, and with them the italics. Not where a file has styles worth keeping.
 */
const hasMovTextFiles = (mediaSource?: MediaSourceInfo | null): boolean => {
  const codecs = mediaSource?.MediaStreams?.filter(
    ({ Type, DeliveryMethod }) =>
      Type === "Subtitle" && DeliveryMethod === "External",
  ).map(({ Codec }) => Codec?.toLowerCase());
  return (
    !!codecs?.includes("mov_text") &&
    !codecs.some((codec) => codec === "ass" || codec === "ssa")
  );
};

export const buildSubtitleStyle = (
  settings: Settings,
  options: {
    scale?: number;
    scaleLocked?: boolean;
    marginY?: number;
    /** What plays: its subtitles can need their own styles left out. */
    mediaSource?: MediaSourceInfo | null;
  } = {},
): NativePlayerSubtitleStyle => {
  const rawOpacity = Number(settings.subtitleBackgroundOpacity ?? 60);
  const opacity = Math.min(
    Math.max(Number.isFinite(rawOpacity) ? rawOpacity : 60, 0),
    100,
  );
  const alpha = Math.round((opacity / 100) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();

  return {
    scale: options.scale ?? settings.subtitleSize,
    scaleLocked: options.scaleLocked,
    marginY: options.marginY ?? settings.subtitleMarginY,
    alignX: settings.subtitleAlignX,
    alignY: settings.subtitleAlignY,
    color: settings.subtitleColor,
    font: settings.subtitleFont,
    background: settings.subtitleBackground ? `#${alpha}000000` : "",
    backgroundPadding: settings.subtitleBackgroundPadding ?? 8,
    assOverride: hasMovTextFiles(options.mediaSource)
      ? "strip"
      : hasCustomSubtitleStyle(settings)
        ? "force"
        : "no",
  };
};

export const applySubtitleStyle = async (
  player: SubtitleStyleTarget | null | undefined,
  style: NativePlayerSubtitleStyle,
): Promise<void> => {
  if (!player) return;

  if (style.scale !== undefined) {
    await player.setSubtitleScale?.(style.scale);
  }
  if (style.marginY !== undefined) {
    await player.setSubtitleMarginY?.(style.marginY);
  }
  if (style.alignX !== undefined) {
    await player.setSubtitleAlignX?.(style.alignX);
  }
  if (style.alignY !== undefined) {
    await player.setSubtitleAlignY?.(style.alignY);
  }
  await player.setSubtitleStyle?.({
    color: style.color,
    font: style.font,
    background: style.background,
    backgroundPadding: style.backgroundPadding,
  });
  if (style.assOverride !== undefined) {
    await player.setSubtitleAssOverride?.(style.assOverride);
  }
};
