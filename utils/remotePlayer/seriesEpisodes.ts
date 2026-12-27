import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { getShowApi } from "@jellyfin/sdk/lib/utils/api";
import { queryResultItems } from "@/utils/jellyfin/queryResult";
import type { QueueEpisode } from "./boundedEpisodeQueue";

/** An episode of the series: what the bound needs, and the server's item for the episode list on screen. */
export interface SeriesEpisode extends QueueEpisode {
  item: BaseItemDto;
}

/**
 * Every episode of the series the server has a file for, in the order its series page shows them. `timeout`: how long
 * the server is waited for, in milliseconds; without one, as long as it takes.
 */
export const seriesEpisodes = async (
  api: Api,
  userId: string,
  seriesId: string,
  timeout?: number,
): Promise<SeriesEpisode[]> => {
  const response = await getShowApi(api).getEpisodes(
    { seriesId, userId, isMissing: false },
    { timeout },
  );
  // Rejects a 200 that is no query result, so the caller logs it instead of moving through an empty series.
  return queryResultItems(response).flatMap((item) =>
    item.Id
      ? [
          {
            id: item.Id,
            name: item.Name ?? null,
            runTimeTicks: item.RunTimeTicks ?? null,
            item,
          },
        ]
      : [],
  );
};
