import { Image } from "expo-image";
import { storage } from "@/utils/mmkv";

type ColorPart = "primary" | "text";
const COLOR_PARTS: readonly ColorPart[] = ["primary", "text"];

/** Where useImageColorsReturn keeps a color it took from an image. */
export const imageColorKey = (uri: string, part: ColorPart): string =>
  `${uri}-${part}`;

// An image's address with a part after it; the app's own keys are plain words.
const isImageColorKey = (key: string): boolean =>
  /^[a-z][a-z\d+.-]*:\/\//i.test(key) &&
  COLOR_PARTS.some((part) => key.endsWith(`-${part}`));

/**
 * The cache a phone clears without losing anything of the user's: the images
 * expo-image keeps, on disk and in memory, and the colors taken from them.
 * Both come back from the server. Downloads, accounts, settings, the query
 * cache the app shows offline and the music cache stay.
 */
export const clearImageCache = async (): Promise<void> => {
  for (const key of storage.getAllKeys()) {
    if (isImageColorKey(key)) storage.remove(key);
  }
  await Promise.all([Image.clearDiskCache(), Image.clearMemoryCache()]);
};
