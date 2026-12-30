import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useGlobalSearchParams } from "expo-router";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { prefetchServerImage } from "@/components/common/ServerImage";
import { useDownload } from "@/providers/DownloadProvider";
import { apiAtom } from "@/providers/JellyfinProvider";
import { ticksToMs } from "@/utils/time";
import {
  getTrickplayInfo,
  type TrickplayInfo,
  trickplaySheetUrl,
} from "@/utils/trickplay";

interface TrickplayUrl {
  x: number;
  y: number;
  url: string;
}

/**
 * Hook to handle trickplay logic for a given item.
 * @param mediaSourceId The playing version, see getTrickplayInfo.
 */
export const useTrickplay = (
  item: BaseItemDto,
  mediaSourceId?: string | null,
) => {
  const api = useAtomValue(apiAtom);
  const { getDownloadedItemById } = useDownload();
  const [trickPlayUrl, setTrickPlayUrl] = useState<TrickplayUrl | null>(null);
  const lastCalculationTime = useRef(0);
  const throttleDelay = 200;
  const isOffline = useGlobalSearchParams().offline === "true";
  const trickplayInfo = useMemo(
    () => getTrickplayInfo(item, mediaSourceId),
    [item, mediaSourceId],
  );

  const itemId = item.Id;

  // Sheets already fetched for this item. Scrubbing past a sheet pulls it into
  // the window below, so the warm region follows the playhead instead of
  // downloading every sheet of the movie the moment playback starts — that
  // spike competed with the first seconds of video for network and image
  // memory, worst on low-RAM TV boxes.
  const prefetchedSheetsRef = useRef(new Set<number>());
  useEffect(() => {
    prefetchedSheetsRef.current.clear();
  }, [trickplayInfo]);

  /** Calculates the trickplay URL for the current progress. */
  const calculateTrickplayUrl = useCallback(
    (progress: number) => {
      const now = Date.now();
      if (
        !trickplayInfo ||
        !itemId ||
        now - lastCalculationTime.current < throttleDelay
      )
        return;
      lastCalculationTime.current = now;
      const { sheetIndex, x, y } = calculateTrickplayTile(
        progress,
        trickplayInfo,
      );
      const path = isOffline
        ? getDownloadedItemById(itemId)?.trickPlayData?.path
        : undefined;
      const { resolution, sourceId, totalImageSheets } = trickplayInfo;
      const sheetUrl = (index: number) => {
        if (path) return `${path}${index}.jpg`;
        if (api)
          return trickplaySheetUrl(api, itemId, resolution, index, sourceId);
        return null;
      };
      const url = sheetUrl(sheetIndex);
      if (!url) return;
      setTrickPlayUrl({ x, y, url });

      const first = Math.max(0, sheetIndex - 1);
      const last = Math.min(totalImageSheets - 1, sheetIndex + 1);
      for (let index = first; index <= last; index++) {
        if (prefetchedSheetsRef.current.has(index)) continue;
        prefetchedSheetsRef.current.add(index);
        const prefetchUrl = index === sheetIndex ? url : sheetUrl(index);
        if (prefetchUrl)
          prefetchServerImage(prefetchUrl, api?.basePath)
            .catch(() => false)
            .then((success) => {
              if (!success) prefetchedSheetsRef.current.delete(index);
            });
      }
    },
    [
      trickplayInfo,
      itemId,
      throttleDelay,
      isOffline,
      getDownloadedItemById,
      api,
    ],
  );

  return {
    trickPlayUrl,
    calculateTrickplayUrl,
    trickplayInfo,
  };
};

export interface TrickplayData {
  Interval?: number;
  TileWidth?: number;
  TileHeight?: number;
  Height?: number;
  Width?: number;
  ThumbnailCount?: number;
}

/**
 * Calculates the specific image sheet and tile offset for a given time.
 * @param progressTicks The current playback time in ticks.
 * @param trickplayInfo The parsed trickplay information object.
 * @returns An object with the image sheet index, and the X/Y coordinates for the tile.
 */
const calculateTrickplayTile = (
  progressTicks: number,
  trickplayInfo: TrickplayInfo,
) => {
  const { data } = trickplayInfo;
  const { Interval, TileWidth, TileHeight } = data;

  if (!Interval || !TileWidth || !TileHeight) {
    throw new Error("Invalid trickplay data provided to calculateTile");
  }

  const currentTimeMs = Math.max(0, ticksToMs(progressTicks));
  const currentTile = Math.floor(currentTimeMs / Interval);

  const tilesPerSheet = TileWidth * TileHeight;
  const sheetIndex = Math.floor(currentTile / tilesPerSheet);
  const tileIndexInSheet = currentTile % tilesPerSheet;

  const x = tileIndexInSheet % TileWidth;
  const y = Math.floor(tileIndexInSheet / TileWidth);

  return { sheetIndex, x, y };
};
