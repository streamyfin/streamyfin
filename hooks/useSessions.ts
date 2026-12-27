import { getSessionApi } from "@jellyfin/sdk/lib/utils/api/session-api";
import { useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { textCollator } from "@/utils/collation";

export interface useSessionsProps {
  refetchInterval: number;
  activeWithinSeconds: number;
}

export const useSessions = ({
  refetchInterval = 5 * 1000,
  activeWithinSeconds = 360,
}: useSessionsProps) => {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { i18n } = useTranslation();

  const { data, isLoading } = useQuery({
    queryKey: ["sessions"],
    queryFn: async () => {
      if (!api || !user?.Policy?.IsAdministrator) {
        return [];
      }
      const response = await getSessionApi(api).getSessions({
        activeWithinSeconds: activeWithinSeconds,
      });

      // A reverse proxy can answer this route with a non-array body (an HTML
      // error page, an error object) that axios passes through as-is.
      const sessions = Array.isArray(response.data) ? response.data : [];
      // By what is playing, A to Z in the app's language, so the list holds
      // still between refreshes.
      const collator = textCollator(i18n.language);
      const result = sessions
        .filter((s) => s.NowPlayingItem)
        .sort((a, b) =>
          collator.compare(
            a.NowPlayingItem?.Name ?? "",
            b.NowPlayingItem?.Name ?? "",
          ),
        );

      return result;
    },
    refetchInterval: refetchInterval,
  });

  return { sessions: data, isLoading };
};

/**
 * The sessions this user can send a Play command to, without this device. The server lists those with an open control
 * connection that the user may control. No `activeWithinSeconds`: a client idle on its home screen keeps its socket
 * while its last activity ages.
 */
export const useControllableSessions = () => {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { i18n } = useTranslation();

  const { data, isLoading } = useQuery({
    queryKey: ["controllableSessions", user?.Id],
    queryFn: async () => {
      if (!api || !user?.Id) return [];
      const response = await getSessionApi(api).getSessions({
        controllableByUserId: user.Id,
      });
      // Same proxy caveat as useSessions above.
      const sessions = Array.isArray(response.data) ? response.data : [];
      // By name, then id: the server puts the last active one first, and a row
      // must not move under a finger when the list refreshes.
      const collator = textCollator(i18n.language);
      return sessions
        .filter((session) => session.DeviceId !== api.deviceInfo.id)
        .sort(
          (a, b) =>
            collator.compare(a.DeviceName ?? "", b.DeviceName ?? "") ||
            (a.Id ?? "").localeCompare(b.Id ?? ""),
        );
    },
    enabled: !!api && !!user?.Id,
    refetchInterval: 5 * 1000,
    gcTime: 0,
  });

  return { sessions: data, isLoading };
};
