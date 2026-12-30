import { Api } from "@jellyfin/sdk";
import { MediaSegmentType } from "@jellyfin/sdk/lib/generated-client/models/media-segment-type";
import { getMediaSegmentApi } from "@jellyfin/sdk/lib/utils/api/media-segment-api";
import { useQuery } from "@tanstack/react-query";
import React from "react";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import type {
  NativePlayerSegment,
  NativePlayerSegmentType,
} from "@/modules/mpv-player/src/NativePlayerPresentation.types";
import { DownloadedItem, MediaTimeSegment } from "@/providers/Downloads/types";
import type { SegmentSkipMode, Settings } from "@/utils/atoms/settings";

export interface SegmentBuckets {
  introSegments: MediaTimeSegment[];
  creditSegments: MediaTimeSegment[];
  recapSegments: MediaTimeSegment[];
  commercialSegments: MediaTimeSegment[];
  previewSegments: MediaTimeSegment[];
}

/**
 * Skip-button label per segment type, shared by every player so none of them
 * invents its own wording.
 *
 * One whole key per type rather than a "Skip {{type}}" template: the article
 * and the agreement change with the noun, so a template cannot be translated
 * correctly ("Passer l'intro" but "Passer le générique").
 */
export const SEGMENT_SKIP_KEY = {
  Intro: "player.skip_intro",
  Outro: "player.skip_credits",
  Recap: "player.skip_recap",
  Commercial: "player.skip_commercial",
  Preview: "player.skip_preview",
} as const satisfies Record<string, string>;

/** "… skipped" notice per segment type. Whole sentences, for the same reason. */
export const SEGMENT_SKIPPED_KEY = {
  Intro: "player.segment_skipped_intro",
  Outro: "player.segment_skipped_outro",
  Recap: "player.segment_skipped_recap",
  Commercial: "player.segment_skipped_commercial",
  Preview: "player.segment_skipped_preview",
} as const satisfies Record<string, string>;

export type SegmentTypeName = keyof typeof SEGMENT_SKIP_KEY;

/**
 * Shape returned by the intro-skipper plugin's `GET /Episode/{id}/Timestamps`
 * (https://github.com/intro-skipper/intro-skipper). Times are in seconds from
 * the start of the file, and `Valid` is the plugin's own `End > 0` check.
 *
 * One call covers all five ranges. Recent plugin versions also publish into
 * Jellyfin's MediaSegments API, so this path only matters for servers where
 * that is off or unavailable.
 */
interface LegacySegment {
  Start: number;
  End: number;
  Valid: boolean;
}

interface LegacyTimestamps {
  Introduction?: LegacySegment;
  Credits?: LegacySegment;
  Recap?: LegacySegment;
  Preview?: LegacySegment;
  Commercial?: LegacySegment;
}

const ticksToSeconds = (ticks: number): number =>
  ticks / JELLYFIN_TICKS_PER_SECOND;

const emptyBuckets = (): SegmentBuckets => ({
  introSegments: [],
  creditSegments: [],
  recapSegments: [],
  commercialSegments: [],
  previewSegments: [],
});

export const useSegments = (
  itemId: string,
  isOffline: boolean,
  downloadedFiles: DownloadedItem[] | undefined,
  api: Api | null,
) => {
  const downloadedItem = React.useMemo(
    () => downloadedFiles?.find((d) => d.item.Id === itemId),
    [downloadedFiles, itemId],
  );

  return useQuery({
    queryKey: ["segments", itemId, isOffline],
    queryFn: async () => {
      if (isOffline && downloadedItem) {
        return getSegmentsForItem(downloadedItem);
      }
      if (!api) {
        throw new Error("API client is not available");
      }
      return fetchAndParseSegments(itemId, api);
    },
    enabled: !!itemId && (isOffline ? !!downloadedItem : !!api),
  });
};

export const getSegmentsForItem = (item: DownloadedItem): SegmentBuckets => ({
  introSegments: item.introSegments || [],
  creditSegments: item.creditSegments || [],
  recapSegments: item.recapSegments || [],
  commercialSegments: item.commercialSegments || [],
  previewSegments: item.previewSegments || [],
});

/** Jellyfin 10.11+ unified MediaSegments API. Returns null so the caller can fall back. */
const fetchMediaSegments = async (
  itemId: string,
  api: Api,
): Promise<SegmentBuckets | null> => {
  try {
    const response = await getMediaSegmentApi(api).getItemSegments({
      itemId,
      includeSegmentTypes: [
        MediaSegmentType.Intro,
        MediaSegmentType.Outro,
        MediaSegmentType.Recap,
        MediaSegmentType.Commercial,
        MediaSegmentType.Preview,
      ],
    });

    const buckets = emptyBuckets();
    for (const segment of response.data.Items ?? []) {
      if (segment.StartTicks == null || segment.EndTicks == null) continue;
      const timeSegment: MediaTimeSegment = {
        startTime: ticksToSeconds(segment.StartTicks),
        endTime: ticksToSeconds(segment.EndTicks),
        text: segment.Type ?? "",
      };

      switch (segment.Type) {
        case MediaSegmentType.Intro:
          buckets.introSegments.push(timeSegment);
          break;
        case MediaSegmentType.Outro:
          buckets.creditSegments.push(timeSegment);
          break;
        case MediaSegmentType.Recap:
          buckets.recapSegments.push(timeSegment);
          break;
        case MediaSegmentType.Commercial:
          buckets.commercialSegments.push(timeSegment);
          break;
        case MediaSegmentType.Preview:
          buckets.previewSegments.push(timeSegment);
          break;
      }
    }

    return buckets;
  } catch (error) {
    // Only fall back when the server genuinely lacks the endpoint. Treating any
    // failure as "pre-10.11" would send a transient 500 or an expired token off
    // to two legacy endpoints that do not exist on a modern server, turning a
    // recoverable error into silently missing segments.
    if (isEndpointUnavailable(error)) return null;
    console.error("[SEGMENTS] MediaSegments request failed", error);
    return emptyBuckets();
  }
};

/** True when the failure means "this server has no such endpoint". */
const isEndpointUnavailable = (error: unknown): boolean => {
  const status = (error as { response?: { status?: number } })?.response
    ?.status;
  return status === 404 || status === 501;
};

/** Pre-10.11 fallback: third-party intro-skipper / chapter-credits plugin endpoints. */
const fetchLegacySegments = async (
  itemId: string,
  api: Api,
): Promise<SegmentBuckets> => {
  const buckets = emptyBuckets();

  try {
    const { data } = await api.pluginGet<LegacyTimestamps>(
      `/Episode/${itemId}/Timestamps`,
    );

    const push = (
      segment: LegacySegment | undefined,
      bucket: MediaTimeSegment[],
      text: string,
    ) => {
      if (!segment?.Valid) return;
      bucket.push({
        startTime: segment.Start,
        endTime: segment.End,
        text,
      });
    };

    push(data.Introduction, buckets.introSegments, "Intro");
    push(data.Credits, buckets.creditSegments, "Outro");
    push(data.Recap, buckets.recapSegments, "Recap");
    push(data.Commercial, buckets.commercialSegments, "Commercial");
    push(data.Preview, buckets.previewSegments, "Preview");
  } catch (error) {
    console.error("[SEGMENTS] Legacy timestamps request failed", error);
  }

  return buckets;
};

export const fetchAndParseSegments = async (
  itemId: string,
  api: Api,
): Promise<SegmentBuckets> => {
  const newSegments = await fetchMediaSegments(itemId, api);
  return newSegments ?? fetchLegacySegments(itemId, api);
};

/**
 * The native player's segments, each with the skip mode the settings give its type, so the native player never reads
 * settings. Emitted in the overlap priority the JS players use (Commercial > Recap > Intro > Preview > Outro): the native
 * side acts on the first segment holding the playhead, so the array order IS the priority. "none" segments are dropped:
 * nothing to show or skip.
 */
export const toNativeSegments = (
  segments: SegmentBuckets,
  settings: Settings | null | undefined,
): NativePlayerSegment[] => {
  const bucketsByType: Array<
    [NativePlayerSegmentType, MediaTimeSegment[], SegmentSkipMode]
  > = [
    [
      "Commercial",
      segments.commercialSegments,
      settings?.skipCommercial ?? "ask",
    ],
    ["Recap", segments.recapSegments, settings?.skipRecap ?? "ask"],
    ["Intro", segments.introSegments, settings?.skipIntro ?? "ask"],
    ["Preview", segments.previewSegments, settings?.skipPreview ?? "ask"],
    ["Outro", segments.creditSegments, settings?.skipOutro ?? "ask"],
  ];
  return bucketsByType.flatMap(([type, bucket, skipMode]) =>
    skipMode === "none"
      ? []
      : bucket.map((segment) => ({
          type,
          startSec: segment.startTime,
          endSec: segment.endTime,
          skipMode,
        })),
  );
};
