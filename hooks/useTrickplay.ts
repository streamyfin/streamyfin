import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useGlobalSearchParams } from "expo-router";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { prefetchServerImage } from "@/components/common/ServerImage";
import { useDownload } from "@/providers/DownloadProvider";
import { apiAtom } from "@/providers/JellyfinProvider";
import { ticksToMs } from "@/utils/time";
import {
  generateTrickplayUrl,
  getTrickplayInfo,
  type TrickplayInfo,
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

  /** Generates the trickplay URL for the given item and sheet index.
   * We change between offline and online trickplay URLs depending on the state of the app. */
  const getTrickplayUrl = useCallback(
    (item: BaseItemDto, sheetIndex: number) => {
      // If we are offline, we can use the downloaded item's trickplay data path
      const downloadedItem = getDownloadedItemById(item.Id!);
      if (isOffline && downloadedItem?.trickPlayData?.path) {
        return `${downloadedItem.trickPlayData.path}${sheetIndex}.jpg`;
      }
      return generateTrickplayUrl(item, sheetIndex, api, mediaSourceId);
    },
    [trickplayInfo, isOffline, getDownloadedItemById, api, mediaSourceId],
  );

  // Sheets already fetched for this item. Scrubbing past a sheet pulls it into
  // the window below, so the warm region follows the playhead instead of
  // downloading every sheet of the movie the moment playback starts — that
  // spike competed with the first seconds of video for network and image
  // memory, worst on low-RAM TV boxes.
  const prefetchedSheetsRef = useRef(new Set<number>());
  useEffect(() => {
    prefetchedSheetsRef.current.clear();
  }, [trickplayInfo]);

  /** Warms the sheets around a seek position: the current one ± 1. */
  const prefetchTrickplayWindow = useCallback(
    (sheetIndex: number) => {
      if (!trickplayInfo || !item.Id) return;
      const first = Math.max(0, sheetIndex - 1);
      const last = Math.min(trickplayInfo.totalImageSheets - 1, sheetIndex + 1);
      for (let index = first; index <= last; index++) {
        if (prefetchedSheetsRef.current.has(index)) continue;
        prefetchedSheetsRef.current.add(index);
        const url = getTrickplayUrl(item, index);
        if (url) prefetchServerImage(url, api?.basePath).catch(() => {});
      }
    },
    [trickplayInfo, item, getTrickplayUrl, api?.basePath],
  );

  /** Calculates the trickplay URL for the current progress. */
  const calculateTrickplayUrl = useCallback(
    (progress: number) => {
      const now = Date.now();
      if (
        !trickplayInfo ||
        !item.Id ||
        now - lastCalculationTime.current < throttleDelay
      )
        return;
      lastCalculationTime.current = now;
      const { sheetIndex, x, y } = calculateTrickplayTile(
        progress,
        trickplayInfo,
      );
      const url = getTrickplayUrl(item, sheetIndex);
      if (url) {
        setTrickPlayUrl({ x, y, url });
        prefetchTrickplayWindow(sheetIndex);
      }
    },
    [
      trickplayInfo,
      item,
      throttleDelay,
      getTrickplayUrl,
      prefetchTrickplayWindow,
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
