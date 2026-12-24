import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { SYNCPLAY_QUEUE_POSTER_WIDTH } from "@/constants/SyncPlay";
import { episodeCode } from "@/utils/episodeLabel";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";

/** Under a queue row's title: the series for an episode, the year for a film. */
export const syncPlayQueueSubtitle = (item: BaseItemDto): string =>
  item.Type === "Episode"
    ? [item.SeriesName, episodeCode(item, ":")].filter(Boolean).join(" · ")
    : item.ProductionYear
      ? String(item.ProductionYear)
      : "";

/** A queue row's poster. An episode's own image is a wide still, so it shows its series. */
export const syncPlayQueuePosterUrl = (
  api: Api | null | undefined,
  item: BaseItemDto | undefined,
): string | null =>
  getItemImageUrl(api, item, "poster", {
    width: SYNCPLAY_QUEUE_POSTER_WIDTH,
  });
