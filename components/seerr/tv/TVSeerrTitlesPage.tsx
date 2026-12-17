import { useCallback } from "react";
import { ScrollView, View } from "react-native";
import { Loader } from "@/components/Loader";
import { TVSeerrPosterCard } from "@/components/tv/TVSeerrPosterCard";
import { SEERR_TV_ROW_CARD_GAP } from "@/constants/Seerr";
import {
  getTVContentTop,
  TV_GRID_LOAD_MORE_DISTANCE,
  useScaledTVSizes,
} from "@/constants/TVSizes";
import useRouter from "@/hooks/useAppRouter";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSeerrDiscoverTitles } from "@/hooks/useSeerrDiscoverData";
import type { SeerrTitlesSource } from "@/hooks/useSeerrDiscoverTitles";
import { scaleSize } from "@/utils/scaleSize";
import { canRequest } from "@/utils/seerr/requests";
import type { MovieResult, TvResult } from "@/utils/seerr/types";

/**
 * A genre's, a network's or a studio's titles on the TV, the phone's page
 * (ParallaxSlideShow) laid out for the remote: its name or logo, then its
 * posters in a grid that grows as it is scrolled.
 */
export const TVSeerrTitlesPage: React.FC<{
  source: SeerrTitlesSource;
  heading: React.ReactNode;
}> = ({ source, heading }) => {
  const insets = useSafeAreaInsets();
  const sizes = useScaledTVSizes();
  const router = useRouter();
  const { titles, loadMore, isLoading, seerrApi, seerrUser } =
    useSeerrDiscoverTitles(source);
  const handleItemPress = useCallback(
    (item: MovieResult | TvResult) =>
      router.push({
        pathname: "/(auth)/(tabs)/(search)/seerr/page",
        params: { id: String(item.id), mediaType: item.mediaType },
      }),
    [router],
  );

  return (
    <ScrollView
      contentContainerStyle={{
        paddingTop: getTVContentTop(insets.top),
        paddingBottom: insets.bottom + 60,
        paddingHorizontal: sizes.padding.horizontal,
      }}
      scrollEventThrottle={64}
      onScroll={({
        nativeEvent: { layoutMeasurement, contentOffset, contentSize },
      }) => {
        if (
          layoutMeasurement.height + contentOffset.y >=
          contentSize.height - scaleSize(TV_GRID_LOAD_MORE_DISTANCE)
        )
          loadMore();
      }}
    >
      <View style={{ marginBottom: 40 }}>{heading}</View>
      {isLoading ? (
        <Loader />
      ) : (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: scaleSize(SEERR_TV_ROW_CARD_GAP),
          }}
        >
          {titles.map((item, index) => (
            <TVSeerrPosterCard
              key={item.id}
              item={item}
              hasTVPreferredFocus={index === 0}
              posterUrl={
                item.posterPath
                  ? seerrApi?.imageProxy(item.posterPath, "w342")
                  : undefined
              }
              canRequest={canRequest(item, seerrUser?.permissions ?? 0)}
              onPress={handleItemPress}
            />
          ))}
        </View>
      )}
    </ScrollView>
  );
};
