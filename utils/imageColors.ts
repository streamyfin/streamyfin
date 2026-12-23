import { Platform } from "react-native";
import type * as ImageColorsType from "react-native-image-colors";
import { IOS_TINTED_GREY_MAX_SATURATION } from "@/constants/RemotePlayer";
import { optionsWithOptionalHeaders } from "@/utils/customHeaders";
import { lchOf } from "@/utils/remotePlayer/remoteTint";

// TV builds leave react-native-image-colors out (react-native.config.js).
const ImageColors = Platform.isTV
  ? null
  : (require("react-native-image-colors") as typeof ImageColorsType);

/** HSV saturation of a `#RRGGBB` color, 0 to 1. */
const saturationOf = (color: string): number => {
  const channels = [1, 3, 5].map((at) =>
    Number.parseInt(color.slice(at, at + 2), 16),
  );
  const max = Math.max(...channels);
  return max === 0 ? 0 : 1 - Math.min(...channels) / max;
};

const chromaOf = (color: string): number => lchOf(color)?.c ?? 0;

/**
 * The most vivid of the colors iOS reads. The background always counts; a text
 * color does unless it is a grey the library tinted.
 */
const mostVivid = ({
  background,
  primary,
  secondary,
  detail,
}: Record<"background" | "primary" | "secondary" | "detail", string>): string =>
  [primary, secondary, detail]
    .filter((color) => saturationOf(color) > IOS_TINTED_GREY_MAX_SATURATION)
    .reduce(
      (best, color) => (chromaOf(color) > chromaOf(best) ? color : best),
      background,
    );

/**
 * The color an image is themed from: Android's dominant color, iOS's detail
 * color, picked to contrast with the image's background. With `vivid`, iOS
 * gives its most vivid one instead, for a surface that takes the image's color.
 * The image may sit behind the user's access gateway, so the request carries
 * their headers; without them the download 403s. Null where the library is
 * absent; rejects when the image does not load.
 */
export const extractImageColor = async (
  uri: string,
  headers?: Record<string, string> | null,
  { vivid = false }: { vivid?: boolean } = {},
): Promise<string | null> => {
  if (!ImageColors?.getColors) return null;
  const colors = await ImageColors.getColors(
    uri,
    optionsWithOptionalHeaders({ fallback: "#fff", cache: false }, headers),
  );
  if (colors.platform === "android") return colors.dominant;
  if (colors.platform === "ios")
    return vivid ? mostVivid(colors) : colors.detail;
  return null;
};
