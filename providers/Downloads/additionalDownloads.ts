import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { Directory, File, Paths } from "expo-file-system";
import {
  getJellyfinHeadersForUrl,
  hasHeaders,
  optionsWithOptionalHeaders,
} from "@/utils/customHeaders";
import { downloadFile } from "@/utils/customHeaders/downloadFile";
import { getItemImage } from "@/utils/getItemImage";
import { getAuthHeaders } from "@/utils/jellyfin/jellyfin";
import { getExternalSubtitleUrl } from "@/utils/jellyfin/subtitleUtils";
import { fetchAndParseSegments, type SegmentBuckets } from "@/utils/segments";
import { generateTrickplayUrl, getTrickplayInfo } from "@/utils/trickplay";
import type { TrickPlayData } from "./types";
import { subtitleFileName, trickplayDirName } from "./utils";

/**
 * Downloads a file whole, or leaves nothing: Android writes straight under the final name, and a
 * title asked for again takes the file that is there for a whole one.
 */
async function downloadWhole(
  url: string,
  destination: File,
  headers: Record<string, string> | undefined,
  customHeaders: Record<string, string> | undefined,
): Promise<void> {
  try {
    await downloadFile(
      url,
      destination,
      optionsWithOptionalHeaders({}, headers),
      customHeaders,
    );
  } catch (error) {
    // With custom headers nothing is written there until it is whole: a file there is not ours.
    if (hasHeaders(customHeaders)) throw error;
    // Another start of the title, cancelled or not, got the same file first and may still write it:
    // neither a whole file to use yet, nor a leftover to delete.
    const isOfAnotherStart = String(error).includes(
      "Destination already exists",
    );
    if (!isOfAnotherStart && destination.exists) destination.delete();
    throw error;
  }
}

/**
 * Downloads trickplay images for an item
 * @returns TrickPlayData with path and size, or undefined if not available
 */
export async function downloadTrickplayImages(
  item: BaseItemDto,
  api: Api,
  videoFileName: string,
  mediaSourceId?: string | null,
): Promise<TrickPlayData | undefined> {
  const trickplayInfo = getTrickplayInfo(item, mediaSourceId);
  if (!trickplayInfo || !item.Id) {
    return undefined;
  }

  const trickplayDir = new Directory(
    Paths.document,
    trickplayDirName(videoFileName),
  );

  // Create directory if it doesn't exist
  try {
    if (!trickplayDir.exists) trickplayDir.create({ intermediates: true });
  } catch (error) {
    console.error("[TRICKPLAY] Failed to create the folder:", error);
    return undefined;
  }

  let totalSize = 0;
  const downloadSheet = async (index: number) => {
    try {
      const url = generateTrickplayUrl(item, index, api, mediaSourceId);
      if (!url) return;

      const destination = new File(trickplayDir, `${index}.jpg`);
      if (!destination.exists) {
        await downloadWhole(
          url,
          destination,
          undefined,
          getJellyfinHeadersForUrl(url, api.basePath),
        );
      }
      totalSize += destination.size;
    } catch (error) {
      console.error(`[TRICKPLAY] Failed to download sheet ${index}:`, error);
    }
  };

  await Promise.all(
    Array.from({ length: trickplayInfo.totalImageSheets }, (_, index) =>
      downloadSheet(index),
    ),
  );

  return {
    path: trickplayDir.uri,
    size: totalSize,
  };
}

/**
 * Downloads external subtitle files and updates their delivery URLs to local paths
 * @returns Updated media source with local subtitle paths
 */
export async function downloadSubtitles(
  mediaSource: MediaSourceInfo,
  videoFileName: string,
  api: Api,
): Promise<MediaSourceInfo> {
  const externalSubtitles = mediaSource.MediaStreams?.filter(
    (stream) =>
      stream.Type === "Subtitle" && stream.DeliveryMethod === "External",
  );

  if (!externalSubtitles || externalSubtitles.length === 0) {
    return mediaSource;
  }

  // Sequential on purpose: concurrent subtitle requests make Jellyfin's
  // first-time extraction race with itself and serve corrupted files
  for (const subtitle of externalSubtitles) {
    const url = getExternalSubtitleUrl(subtitle, {
      offline: false,
      basePath: api.basePath,
    });
    if (!url) continue;

    try {
      const destination = new File(
        Paths.document,
        subtitleFileName(videoFileName, subtitle),
      );

      // Skip if already exists
      if (!destination.exists) {
        // No Jellyfin credentials on a URL the server does not host.
        const proxyHeaders = getJellyfinHeadersForUrl(url, api.basePath);
        const headers = subtitle.IsExternalUrl
          ? undefined
          : getAuthHeaders(api);
        await downloadWhole(url, destination, headers, proxyHeaders);
      }
      subtitle.DeliveryUrl = destination.uri;
    } catch (error) {
      console.error(
        `[SUBTITLES] Failed to download subtitle ${subtitle.Index}:`,
        error,
      );
    }
  }

  return mediaSource;
}

/**
 * Downloads and saves the cover image for an item
 * @returns Path to the saved image, or undefined if failed
 */
export async function downloadCoverImage(
  item: BaseItemDto,
  api: Api,
  saveImageFn: (itemId: string, url?: string) => Promise<void>,
): Promise<string | undefined> {
  if (!item.Id) {
    console.log(`[COVER] No item ID for cover image`);
    return undefined;
  }

  try {
    const itemImage = getItemImage({
      item,
      api,
      kind: "primary",
      width: 500,
      pixels: true,
    });

    if (!itemImage?.uri) {
      return undefined;
    }

    await saveImageFn(item.Id, itemImage.uri);

    return itemImage.uri;
  } catch (error) {
    console.error(`[COVER] Failed to download cover image:`, error);
    return undefined;
  }
}

/**
 * Downloads and saves the series primary image for an episode
 * @returns Path to the saved image, or undefined if failed
 */
export async function downloadSeriesImage(
  item: BaseItemDto,
  saveSeriesImageFn: (item: BaseItemDto) => Promise<void>,
): Promise<void> {
  if (item.Type !== "Episode" || !item.SeriesId) {
    return;
  }

  try {
    await saveSeriesImageFn(item);
  } catch (error) {
    console.error(`[COVER] Failed to download series image:`, error);
  }
}

/**
 * Fetches intro and credit segments for an item
 */
export async function fetchSegments(
  itemId: string,
  api: Api,
): Promise<Partial<SegmentBuckets>> {
  try {
    // Persist every bucket, not just intro and outro: the player offers a skip
    // mode per segment type, so recap, commercial and preview have to survive
    // into offline playback too.
    return await fetchAndParseSegments(itemId, api);
  } catch (error) {
    console.error(`[SEGMENTS] Failed to fetch segments:`, error);
    return {};
  }
}

/**
 * Writes the files that go with a video, before the video itself is asked for. One that fails is
 * left out, and never keeps the video from starting.
 */
export async function downloadAdditionalAssets(params: {
  item: BaseItemDto;
  mediaSource: MediaSourceInfo;
  /** The name the video will have: the subtitles and the trickplay folder are named after it. */
  videoFileName: string;
  api: Api;
  saveImageFn: (itemId: string, url?: string) => Promise<void>;
  saveSeriesImageFn: (item: BaseItemDto) => Promise<void>;
}): Promise<
  {
    trickPlayData?: TrickPlayData;
    updatedMediaSource: MediaSourceInfo;
  } & Partial<SegmentBuckets>
> {
  const {
    item,
    mediaSource,
    videoFileName,
    api,
    saveImageFn,
    saveSeriesImageFn,
  } = params;

  // Run all downloads in parallel for speed
  const [
    trickPlayData,
    updatedMediaSource,
    segments,
    // Cover images (fire and forget, errors are logged)
  ] = await Promise.all([
    downloadTrickplayImages(item, api, videoFileName, mediaSource.Id),
    downloadSubtitles(mediaSource, videoFileName, api),
    item.Id
      ? fetchSegments(item.Id, api)
      : Promise.resolve({} as Partial<SegmentBuckets>),
    // Cover image downloads (run but don't wait for results)
    downloadCoverImage(item, api, saveImageFn).catch((err) => {
      console.error("[COVER] Error downloading cover:", err);
      return undefined;
    }),
    downloadSeriesImage(item, saveSeriesImageFn).catch((err) => {
      console.error("[COVER] Error downloading series image:", err);
      return undefined;
    }),
  ]);

  return {
    trickPlayData,
    updatedMediaSource,
    ...segments,
  };
}
