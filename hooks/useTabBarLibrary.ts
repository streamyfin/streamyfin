import { getUserViewApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import { useMemo } from "react";
import { Platform } from "react-native";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import {
  resolveTabBarLibrary,
  type TabBarLibrary,
} from "@/utils/library/tabBarLibrary";

// Only its own setting: the tab bar reads this, and renders with it.
const storedLibraryAtom = selectAtom(
  effectiveSettingsAtom,
  (settings) => settings?.tabBarLibrary ?? null,
);

/**
 * The library with a tab of its own on the phone, null without one. Spec:
 * hooks/useTabBarLibrary.test.tsx.
 */
export const useTabBarLibrary = (): TabBarLibrary | null => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const stored = useAtomValue(storedLibraryAtom);
  const wanted = Platform.isTV ? null : stored;

  // The Library tab's own query: one request for both.
  const { data: views } = useQuery({
    queryKey: ["user-views", user?.Id],
    queryFn: async () =>
      (await getUserViewApi(api!).getUserViews({ userId: user?.Id })).data
        .Items ?? null,
    staleTime: 60,
    enabled: !!wanted && !!api && !!user?.Id,
  });

  return useMemo(
    () => resolveTabBarLibrary(wanted, views, user?.ServerId),
    [wanted, views, user?.ServerId],
  );
};
