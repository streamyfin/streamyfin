import { File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import type * as ImageColorsType from "react-native-image-colors";
import {
  IOS_TINTED_GREY_MAX_SATURATION,
  REMOTE_TINT_MIN_CHROMA,
} from "@/constants/RemotePlayer";
import { hasHeaders } from "@/utils/customHeaders";
import { downloadFile } from "@/utils/customHeaders/downloadFile";
import { lchOf } from "@/utils/remotePlayer/remoteTint";

// TV builds exclude this module via plugins/withTVAutolinking.ts.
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
 * Android's dominant color, or a vivid one where that is too grey to tint with:
 * of four covers in one image, the most common color is often a grey.
 */
const dominantOrVivid = ({
  dominant,
  vibrant,
  darkVibrant,
  lightVibrant,
}: Record<
  "dominant" | "vibrant" | "darkVibrant" | "lightVibrant",
  string
>): string =>
  [dominant, vibrant, darkVibrant, lightVibrant].find(
    (color) => chromaOf(color) >= REMOTE_TINT_MIN_CHROMA,
  ) ?? dominant;

/**
 * The color an image is themed from: Android's dominant color, iOS's detail
 * color, picked to contrast with the image's background. With `vivid`, for
 * a surface that takes the image's color, iOS gives its most vivid one instead,
 * and Android a vivid one in place of a grey.
 * The image may sit behind the user's access gateway, so the request carries
 * their headers; without them the download 403s. The library's own request
 * would take them along a redirect: with any, it reads the image from the
 * phone. Null where the library is absent; rejects when the image does not load.
 */
export const extractImageColor = async (
  uri: string,
  headers?: Record<string, string> | null,
  { vivid = false }: { vivid?: boolean } = {},
): Promise<string | null> => {
  if (!ImageColors?.getColors) return null;
  const getColors = (from: string) =>
    ImageColors.getColors(from, { fallback: "#fff", cache: false });
  let colors: Awaited<ReturnType<typeof getColors>>;
  if (hasHeaders(headers)) {
    const copy = new File(
      Paths.cache,
      `colors-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    try {
      await downloadFile(uri, copy, {}, headers);
      colors = await getColors(copy.uri);
    } finally {
      if (copy.exists) copy.delete();
    }
  } else {
    colors = await getColors(uri);
  }
  if (colors.platform === "android")
    return vivid ? dominantOrVivid(colors) : colors.dominant;
  if (colors.platform === "ios")
    return vivid ? mostVivid(colors) : colors.detail;
  return null;
};
