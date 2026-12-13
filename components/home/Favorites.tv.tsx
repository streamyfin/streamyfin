import type { BaseItemKind } from "@jellyfin/sdk/lib/generated-client";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useAtom } from "jotai";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView, View } from "react-native";
import heart from "@/assets/icons/heart.fill.png";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { InfiniteScrollingCollectionList } from "@/components/home/InfiniteScrollingCollectionList.tv";
import { Colors } from "@/constants/Colors";
import { getTVContentTop } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";

const HORIZONTAL_PADDING = 60;
const SECTION_GAP = 10;

type FavoriteTypes =
  | "Series"
  | "Movie"
  | "Episode"
  | "Video"
  | "BoxSet"
  | "Playlist";
type EmptyState = Record<FavoriteTypes, boolean>;

export const Favorites = () => {
  const typography = useScaledTVTypography();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const isAppleTV = Platform.OS === "ios";
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  // Signing out clears the api, the user and the query cache while this tab
  // stays mounted: the rows wait for the next session instead of fetching.
  const hasSession = !!api && !!user?.Id;
  const pageSize = 20;
  const [emptyState, setEmptyState] = useState<EmptyState>({
    Series: false,
    Movie: false,
    Episode: false,
    Video: false,
    BoxSet: false,
    Playlist: false,
  });

  const fetchFavoritesByType = useCallback(
    async (
      itemType: BaseItemKind,
      startIndex: number = 0,
      limit: number = 20,
    ) => {
      // The rows are disabled without a session. Should a fetch get here
      // anyway, throw: an empty page would be cached as a success and kept
      // into the next session.
      if (!api || !user?.Id) {
        throw new Error("Favorites requested without a session");
      }
      const response = await getLibraryApi(api).getItems({
        userId: user?.Id,
        sortBy: ["SeriesSortName", "SortName"],
        sortOrder: ["Ascending"],
        filters: ["IsFavorite"],
        recursive: true,
        fields: ["PrimaryImageAspectRatio"],
        collapseBoxSetItems: false,
        excludeLocationTypes: ["Virtual"],
        enableTotalRecordCount: false,
        startIndex: startIndex,
        limit: limit,
        includeItemTypes: [itemType],
      });
      const items = response.data.Items || [];

      if (startIndex === 0) {
        setEmptyState((prev) => ({
          ...prev,
          [itemType as FavoriteTypes]: items.length === 0,
        }));
      }

      return items;
    },
    [api, user],
  );

  useEffect(() => {
    setEmptyState({
      Series: false,
      Movie: false,
      Episode: false,
      Video: false,
      BoxSet: false,
      Playlist: false,
    });
  }, [api, user]);

  const areAllEmpty = () => {
    const loadedCategories = Object.values(emptyState);
    return (
      loadedCategories.length > 0 &&
      loadedCategories.every((isEmpty) => isEmpty)
    );
  };

  const fetchFavoriteSeries = useCallback(
    ({ pageParam }: { pageParam: number }) =>
      fetchFavoritesByType("Series", pageParam, pageSize),
    [fetchFavoritesByType, pageSize],
  );
  const fetchFavoriteMovies = useCallback(
    ({ pageParam }: { pageParam: number }) =>
      fetchFavoritesByType("Movie", pageParam, pageSize),
    [fetchFavoritesByType, pageSize],
  );
  const fetchFavoriteEpisodes = useCallback(
    ({ pageParam }: { pageParam: number }) =>
      fetchFavoritesByType("Episode", pageParam, pageSize),
    [fetchFavoritesByType, pageSize],
  );
  const fetchFavoriteVideos = useCallback(
    ({ pageParam }: { pageParam: number }) =>
      fetchFavoritesByType("Video", pageParam, pageSize),
    [fetchFavoritesByType, pageSize],
  );
  const fetchFavoriteBoxsets = useCallback(
    ({ pageParam }: { pageParam: number }) =>
      fetchFavoritesByType("BoxSet", pageParam, pageSize),
    [fetchFavoritesByType, pageSize],
  );
  const fetchFavoritePlaylists = useCallback(
    ({ pageParam }: { pageParam: number }) =>
      fetchFavoritesByType("Playlist", pageParam, pageSize),
    [fetchFavoritesByType, pageSize],
  );

  if (areAllEmpty()) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: HORIZONTAL_PADDING,
        }}
      >
        <Image
          style={{
            width: 64,
            height: 64,
            marginBottom: 16,
            tintColor: Colors.primary,
          }}
          contentFit='contain'
          source={heart}
        />
        <Text
          style={{
            fontSize: typography.heading,
            fontWeight: "bold",
            marginBottom: 8,
            color: "#FFFFFF",
          }}
        >
          {t("favorites.noDataTitle")}
        </Text>
        <Text
          style={{
            textAlign: "center",
            opacity: 0.7,
            fontSize: typography.body,
            color: "#FFFFFF",
          }}
        >
          {t("favorites.noData")}
        </Text>
      </View>
    );
  }

  // UIKit already applies the safe-area insets to this scroll view on Apple TV.
  const contentInsets = isAppleTV ? { top: 0, bottom: 0 } : insets;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior={isAppleTV ? "automatic" : undefined}
      nestedScrollEnabled
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        paddingTop: getTVContentTop(contentInsets.top),
        paddingBottom: contentInsets.bottom + 60,
      }}
    >
      <View style={{ gap: SECTION_GAP }}>
        <InfiniteScrollingCollectionList
          focusAcrossRow={isAppleTV}
          queryFn={fetchFavoriteSeries}
          queryKey={["home", "favorites", "series"]}
          title={t("favorites.series")}
          hideIfEmpty
          enabled={hasSession}
          pageSize={pageSize}
        />
        <InfiniteScrollingCollectionList
          focusAcrossRow={isAppleTV}
          queryFn={fetchFavoriteMovies}
          queryKey={["home", "favorites", "movies"]}
          title={t("favorites.movies")}
          hideIfEmpty
          enabled={hasSession}
          orientation='vertical'
          pageSize={pageSize}
        />
        <InfiniteScrollingCollectionList
          focusAcrossRow={isAppleTV}
          queryFn={fetchFavoriteEpisodes}
          queryKey={["home", "favorites", "episodes"]}
          title={t("favorites.episodes")}
          hideIfEmpty
          enabled={hasSession}
          pageSize={pageSize}
        />
        <InfiniteScrollingCollectionList
          focusAcrossRow={isAppleTV}
          queryFn={fetchFavoriteVideos}
          queryKey={["home", "favorites", "videos"]}
          title={t("favorites.videos")}
          hideIfEmpty
          enabled={hasSession}
          pageSize={pageSize}
        />
        <InfiniteScrollingCollectionList
          focusAcrossRow={isAppleTV}
          queryFn={fetchFavoriteBoxsets}
          queryKey={["home", "favorites", "boxsets"]}
          title={t("favorites.boxsets")}
          hideIfEmpty
          enabled={hasSession}
          pageSize={pageSize}
        />
        <InfiniteScrollingCollectionList
          focusAcrossRow={isAppleTV}
          queryFn={fetchFavoritePlaylists}
          queryKey={["home", "favorites", "playlists"]}
          title={t("favorites.playlists")}
          hideIfEmpty
          enabled={hasSession}
          pageSize={pageSize}
        />
      </View>
    </ScrollView>
  );
};
