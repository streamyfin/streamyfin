import { useCallback, useState } from "react";
import { Platform, RefreshControl, ScrollView, View } from "react-native";
import { Favorites } from "@/components/home/Favorites";
import { Favorites as TVFavorites } from "@/components/home/Favorites.tv";
import { useClearHeader } from "@/hooks/useClearHeader";
import { useInvalidatePlaybackProgressCache } from "@/hooks/useRevalidatePlaybackProgressCache";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";

// Covered by components/home/FavoritesPage.test.tsx.
export default function FavoritesPage() {
  const invalidateCache = useInvalidatePlaybackProgressCache();

  const [loading, setLoading] = useState(false);
  const refetch = useCallback(async () => {
    setLoading(true);
    await invalidateCache();
    setLoading(false);
  }, [invalidateCache]);
  const insets = useSafeAreaInsets();
  const header = useClearHeader();

  if (Platform.isTV) {
    return <TVFavorites />;
  }

  return (
    <ScrollView
      nestedScrollEnabled
      contentInsetAdjustmentBehavior='automatic'
      onScroll={header.onScroll}
      refreshControl={
        <RefreshControl
          refreshing={loading}
          onRefresh={refetch}
          progressViewOffset={header.refreshOffset}
        />
      }
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
        paddingBottom: 16,
      }}
    >
      <View
        style={{
          paddingTop: Platform.OS === "android" ? header.inset + 10 : 0,
        }}
      >
        <Favorites />
      </View>
    </ScrollView>
  );
}
