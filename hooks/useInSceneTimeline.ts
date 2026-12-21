import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useQuery } from "@tanstack/react-query";
import {
  fetchXRayTimeline,
  type InSceneTimeline,
  toInSceneTimeline,
} from "@/utils/xray";

/**
 * Who is on screen and when in the media source playing, from the X-Ray server
 * plugin. Null without the plugin or a timeline; never fetched offline.
 */
export const useInSceneTimeline = (
  api: Api | null | undefined,
  item: BaseItemDto | null | undefined,
  mediaSourceId: string | null | undefined,
  offline: boolean,
) =>
  useQuery({
    queryKey: ["xray", mediaSourceId],
    queryFn: async (): Promise<InSceneTimeline | null> => {
      if (!api || !mediaSourceId) return null;
      const timeline = await fetchXRayTimeline(api, mediaSourceId);
      return timeline ? toInSceneTimeline(timeline, api, item?.People) : null;
    },
    enabled: !!api && !!mediaSourceId && !offline,
    // A timeline changes only when the server analyses the file again.
    staleTime: Number.POSITIVE_INFINITY,
  }).data ?? null;
