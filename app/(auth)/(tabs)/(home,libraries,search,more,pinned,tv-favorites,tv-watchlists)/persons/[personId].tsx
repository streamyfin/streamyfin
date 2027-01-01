import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useAtom } from "jotai";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { Image } from "@/components/common/ServerImage";
import { InfiniteScrollingCollectionList } from "@/components/home/InfiniteScrollingCollectionList";
import { Loader } from "@/components/Loader";
import { MoviesTitleHeader } from "@/components/movies/MoviesTitleHeader";
import { OverviewText } from "@/components/OverviewText";
import {
  PARALLAX_HEADER_HEIGHT,
  ParallaxScrollView,
} from "@/components/ParallaxPage";
import { TVActorPage } from "@/components/persons/TVActorPage";
import { useIsClockOnLight } from "@/hooks/useIsClockOnLight";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { getUserItemData } from "@/utils/jellyfin/user-library/getUserItemData";

const PAGE_SIZE = 16;

const page: React.FC = () => {
  const local = useLocalSearchParams();
  const { personId } = local as { personId: string };

  // Render TV-optimized page on TV platforms
  if (Platform.isTV) {
    return <TVActorPage personId={personId} />;
  }

  return <MobileActorPage personId={personId} />;
};

const MobileActorPage: React.FC<{ personId: string }> = ({ personId }) => {
  const { t } = useTranslation();

  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { width: windowWidth } = usePageDimensions();

  const { data: item, isLoading: l1 } = useQuery({
    queryKey: ["item", personId],
    queryFn: async () =>
      await getUserItemData({
        api,
        userId: user?.Id,
        itemId: personId,
      }),
    enabled: !!personId && !!api,
    staleTime: 60,
  });

  const fetchItems = useCallback(
    async ({ pageParam }: { pageParam: number }): Promise<BaseItemDto[]> => {
      if (!api || !user?.Id) return [];

      const response = await getLibraryApi(api).getItems({
        userId: user.Id,
        personIds: [personId],
        startIndex: pageParam,
        limit: PAGE_SIZE,
        sortOrder: ["Descending", "Descending", "Ascending"],
        includeItemTypes: ["Movie", "Series"],
        recursive: true,
        fields: [
          "ParentId",
          "PrimaryImageAspectRatio",
          "ParentId",
          "PrimaryImageAspectRatio",
        ],
        sortBy: ["PremiereDate", "ProductionYear", "SortName"],
        collapseBoxSetItems: false,
      });

      return response.data.Items ?? [];
    },
    [api, user?.Id, personId],
  );

  const backdropUrl = useMemo(
    () =>
      getItemImageUrl(api, item, "backdrop", {
        // The image covers the header, which spans the window.
        width: windowWidth,
        height: PARALLAX_HEADER_HEIGHT,
      }),
    [api, item, windowWidth],
  );

  const { isClockOnLight, onDisplay } = useIsClockOnLight(
    item,
    "backdrop",
    { width: windowWidth, height: PARALLAX_HEADER_HEIGHT },
    { enabled: true },
  );

  if (l1)
    return (
      <View className='justify-center items-center h-full'>
        <Loader />
      </View>
    );

  if (!item?.Id) return null;

  return (
    <ParallaxScrollView
      isClockOnLight={isClockOnLight}
      headerImage={
        backdropUrl ? (
          <Image
            source={{
              uri: backdropUrl,
            }}
            onDisplay={onDisplay}
            style={{
              width: "100%",
              height: "100%",
            }}
          />
        ) : (
          <View
            style={{
              width: "100%",
              height: "100%",
              backgroundColor: "#1a1a1a",
            }}
          />
        )
      }
    >
      <View className='flex flex-col space-y-4 my-4'>
        <View className='px-4 mb-4'>
          <MoviesTitleHeader item={item} className='mb-4' />
          <OverviewText text={item.Overview} />
        </View>

        <InfiniteScrollingCollectionList
          title={t("item_card.appeared_in")}
          queryKey={["actor", "movies", personId]}
          queryFn={fetchItems}
          pageSize={PAGE_SIZE}
        />
      </View>
    </ParallaxScrollView>
  );
};

export default page;
