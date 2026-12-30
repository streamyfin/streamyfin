import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import {
  NOTIFICATIONS_OFFERED_QUERY,
  NOTIFICATIONS_OFFERED_STALE_MS,
} from "@/constants/Notifications";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  getMyNotifications,
  type MyNotifications,
  myNotificationsKey,
} from "@/utils/notificationPreferences";
import { isNotFound, retryPluginRead } from "@/utils/pluginReads";
import { confirmMissingRoute } from "@/utils/pluginSettingsSource";

/**
 * Whether the server's plugin has the Notifications screen, false until it answered. A
 * query of its own rather than `useMyNotifications`, which reads everything again at each
 * visit: a missing route is an answer here, and kept like the other one.
 */
export const useNotificationsOffered = (): boolean => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const queryClient = useQueryClient();

  const { data } = useQuery({
    queryKey: [NOTIFICATIONS_OFFERED_QUERY, api?.basePath, user?.Id],
    queryFn: async () => {
      try {
        const mine = await getMyNotifications(api!);
        // The screen opens on them at once. Not over what it holds, which a
        // switch may have changed since.
        queryClient.setQueryData<MyNotifications>(
          myNotificationsKey(api?.basePath, user?.Id),
          (shown) => shown ?? mine,
        );
        return true;
      } catch (error) {
        if (!isNotFound(error)) throw error;
        // Kept for an hour, so never on a proxy's word: the last answer stands
        // then, and the next visit asks again.
        await confirmMissingRoute(api!);
        return false;
      }
    },
    enabled: !!api && !!user?.Id,
    staleTime: NOTIFICATIONS_OFFERED_STALE_MS,
    retry: retryPluginRead,
  });

  return data === true;
};
