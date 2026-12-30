import { useSegments } from "expo-router";
import { useEffect } from "react";
import useRouter from "@/hooks/useAppRouter";
import { isTabRoute } from "@/hooks/useTVBackHandler";
import { useWatchlistsShown } from "@/hooks/useWatchlistsShown";
import { isTVTabGone } from "@/utils/tvTabs";

/**
 * Goes home when the settings take Watchlists out of the TV tab bar while it
 * is open. The Android TV bar would stay on a tab it no longer shows, and
 * Expo Router draws no native tab while the selected one is hidden: a black
 * screen on Apple TV.
 */
export const useLeaveGoneTVTab = () => {
  const watchlists = useWatchlistsShown();
  const router = useRouter();
  const gone = isTVTabGone(useSegments().find(isTabRoute), watchlists);
  useEffect(() => {
    if (gone) router.replace("/(auth)/(tabs)/(home)");
  }, [gone, router]);
};
