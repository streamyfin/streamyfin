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
 * plugin. Null without the plugin or a timeline, and always null offline: a
 * timeline cached while online would offer headshots that need the server.
 */
export const useInSceneTimeline = (
  api: Api | null | undefined,
  item: BaseItemDto | null | undefined,
  mediaSourceId: string | null | undefined,
  offline: boolean,
) => {
  const { data } = useQuery({
    queryKey: ["xray", mediaSourceId],
    queryFn: async (): Promise<InSceneTimeline | null> => {
      if (!api || !mediaSourceId) return null;
      const timeline = await fetchXRayTimeline(api, mediaSourceId);
      return timeline ? toInSceneTimeline(timeline, api, item?.People) : null;
    },
    enabled: !!api && !!mediaSourceId && !offline,
    // A timeline changes only when the server analyses the file again. No
    // timeline (no plugin yet, not analysed yet, a failed request) is asked
    // again the next time the player opens.
    staleTime: (query) =>
      query.state.data == null ? 0 : Number.POSITIVE_INFINITY,
  });
  return offline ? null : (data ?? null);
};
