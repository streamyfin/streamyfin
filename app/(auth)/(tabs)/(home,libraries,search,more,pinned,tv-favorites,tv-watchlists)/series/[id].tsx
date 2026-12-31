import { useLocalSearchParams, useNavigation } from "expo-router";
import { useAtom } from "jotai";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import { Platform, View } from "react-native";
import { AddToFavorites } from "@/components/AddToFavorites";
import { OutputButton } from "@/components/cast/OutputButton";
import {
  HeaderBacking,
  useHeaderBacking,
} from "@/components/common/HeaderBacking";
import { HeaderButtonGroup } from "@/components/common/HeaderButton";
import { Image } from "@/components/common/ServerImage";
import {
  ItemPageSkeleton,
  PlayRowSkeleton,
} from "@/components/ItemPageSkeleton";
import { ItemMoreMenu } from "@/components/item/ItemMoreMenu";
import { ParallaxScrollView } from "@/components/ParallaxPage";
import { SimilarItems } from "@/components/SimilarItems";
import { NextUp } from "@/components/series/NextUp";
import {
  SeasonPicker,
  seasonIndexAtom,
} from "@/components/series/SeasonPicker";
import { SeriesHeader } from "@/components/series/SeriesHeader";
import { SeriesPlayRow } from "@/components/series/SeriesPlayRow";
import { TVSeriesPage } from "@/components/series/TVSeriesPage";
import { useSeriesQueries } from "@/components/series/useSeriesQueries";
import { LOGO_HEIGHT } from "@/constants/Images";
import { useIsClockOnLight } from "@/hooks/useIsClockOnLight";
import { useLeaveWhenGone } from "@/hooks/useLeaveWhenGone";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { usePictureTint } from "@/hooks/usePictureTint";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { playableQueueItems, useShuffleQueue } from "@/hooks/useShuffleQueue";
import { useTintedHeaderHeight } from "@/hooks/useTintedHeaderHeight";
import { apiAtom } from "@/providers/JellyfinProvider";
import { OfflineModeProvider } from "@/providers/OfflineModeProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { storage } from "@/utils/mmkv";
import { getSeriesPlaybackTarget } from "@/utils/seriesPlaybackTarget";

const page: React.FC = () => {
  const navigation = useNavigation();
  const { width: windowWidth } = usePageDimensions();
  const insets = useSafeAreaInsets();
  const headerHeight = useTintedHeaderHeight();
  const headerBacking = useHeaderBacking();
  const params = useLocalSearchParams();
  const {
    id: seriesId,
    seasonIndex,
    offline: offlineParam,
  } = params as {
    id: string;
    seasonIndex?: string;
    offline?: string;
  };

  const isOffline = offlineParam === "true";
  const [, setSeasonIndexState] = useAtom(seasonIndexAtom);
  const processedSeasonRequest = useRef<string | null>(null);
  const requestedSeasonIndex = useMemo(() => {
    if (seasonIndex === undefined) return undefined;
    const requested = Number(seasonIndex);
    return Number.isFinite(requested) ? requested : undefined;
  }, [seasonIndex]);

  const [api] = useAtom(apiAtom);
  const { startShuffle } = useShuffleQueue();

  // The series and its episodes, from the server or, offline, from the
  // downloads. Covered by components/series/useSeriesQueries.test.tsx.
  const { item, isItemLoading, allEpisodes, isLoading } = useSeriesQueries(
    seriesId,
    isOffline,
  );

  // Offline, the series is nothing but its downloaded episodes, so the series
  // query answers null once the last one is deleted. There is nothing left to
  // show here: go back to the downloads instead of leaving an empty screen.
  useLeaveWhenGone(isOffline && item === null);

  // For offline mode, use stored base64 image
  const base64Image = useMemo(() => {
    if (isOffline) {
      return storage.getString(seriesId);
    }
    return null;
  }, [isOffline, seriesId]);

  const backdropUrl = useMemo(() => {
    if (isOffline && base64Image) {
      return `data:image/jpeg;base64,${base64Image}`;
    }
    return getItemImageUrl(api, item, "backdrop", {
      width: windowWidth,
      height: headerHeight,
    });
  }, [isOffline, base64Image, api, item, windowWidth, headerHeight]);

  const logoUrl = useMemo(() => {
    if (isOffline) {
      return null; // No logo in offline mode
    }
    return getItemImageUrl(api, item, "logo", {
      height: LOGO_HEIGHT,
    });
  }, [isOffline, api, item]);

  useEffect(() => {
    if (requestedSeasonIndex === undefined) {
      processedSeasonRequest.current = null;
      return;
    }
    if (allEpisodes === undefined) return;

    const requestKey = `${seriesId}:${requestedSeasonIndex}`;
    if (processedSeasonRequest.current === requestKey) return;
    processedSeasonRequest.current = requestKey;

    const seasonExists = allEpisodes.some(
      (episode) => episode.ParentIndexNumber === requestedSeasonIndex,
    );
    if (!seasonExists) return;

    setSeasonIndexState((state) => {
      if (state[seriesId] === requestedSeasonIndex) return state;
      return { ...state, [seriesId]: requestedSeasonIndex };
    });
  }, [allEpisodes, requestedSeasonIndex, seriesId, setSeasonIndexState]);

  const initialSeasonIndex = useMemo(() => {
    if (requestedSeasonIndex !== undefined) return requestedSeasonIndex;
    return (
      getSeriesPlaybackTarget(allEpisodes ?? [])?.ParentIndexNumber ?? undefined
    );
  }, [allEpisodes, requestedSeasonIndex]);

  useEffect(() => {
    // Counted the way the queue is built: placeholders for missing episodes
    // have nothing to shuffle, and one episode is no shuffle.
    const onShuffle =
      allEpisodes && playableQueueItems(allEpisodes).length > 1
        ? () => startShuffle(allEpisodes, { isOffline })
        : undefined;

    // The other header buttons need the server.
    if (isOffline) {
      navigation.setOptions({
        headerRight:
          item && onShuffle && !Platform.isTV
            ? () => (
                <HeaderBacking backing={headerBacking}>
                  <HeaderButtonGroup>
                    <ItemMoreMenu
                      item={item}
                      canSyncPlay={false}
                      onShuffle={onShuffle}
                      canPlayRemotely={false}
                      canAddToWatchlist={false}
                    />
                  </HeaderButtonGroup>
                </HeaderBacking>
              )
            : undefined,
      });
      return;
    }

    navigation.setOptions({
      headerRight: () =>
        !Platform.isTV && !isLoading && item ? (
          <HeaderBacking backing={headerBacking}>
            <HeaderButtonGroup>
              <OutputButton offline={isOffline} />
              <AddToFavorites item={item} />
              <ItemMoreMenu
                item={item}
                // The trailer is there without episodes, a group is not.
                canSyncPlay={!!allEpisodes?.length}
                syncPlayItems={allEpisodes}
                onShuffle={onShuffle}
                canPlayRemotely={false}
                canAddToWatchlist={false}
              />
            </HeaderButtonGroup>
          </HeaderBacking>
        ) : null,
    });
  }, [allEpisodes, isLoading, item, isOffline, startShuffle, headerBacking]);

  const { tint, buttonColors } = usePictureTint(
    item,
    "backdrop",
    isOffline ? backdropUrl : null,
  );
  const { isClockOnLight, onDisplay } = useIsClockOnLight(
    item,
    "backdrop",
    { width: windowWidth, height: headerHeight },
    { enabled: !isOffline },
  );

  if (!item)
    return isItemLoading && !Platform.isTV ? <ItemPageSkeleton /> : null;

  // TV version
  if (Platform.isTV) {
    return (
      <OfflineModeProvider isOffline={isOffline}>
        <TVSeriesPage
          item={item}
          allEpisodes={allEpisodes}
          isLoading={isLoading}
          initialSeasonIndex={initialSeasonIndex}
        />
      </OfflineModeProvider>
    );
  }

  return (
    <OfflineModeProvider isOffline={isOffline}>
      <ParallaxScrollView
        headerHeight={headerHeight}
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
        tint={tint}
        headerOverPicture
        headerBacking={headerBacking}
        isClockOnLight={isClockOnLight}
      >
        <View
          className='flex flex-col'
          style={{ paddingLeft: insets.left, paddingRight: insets.right }}
        >
          <SeriesHeader item={item} logoUrl={logoUrl} pageColor={tint?.top}>
            {/* Its room is kept while the episodes load: coming later, it
                pushed the description down. */}
            {isLoading ? (
              <PlayRowSkeleton />
            ) : (
              !!allEpisodes?.length && (
                <SeriesPlayRow
                  episodes={allEpisodes}
                  colors={buttonColors}
                  isOffline={isOffline}
                />
              )
            )}
          </SeriesHeader>
          {!isOffline && (
            <View className='mb-4'>
              <NextUp seriesId={seriesId} />
            </View>
          )}
          {allEpisodes !== undefined && (
            <SeasonPicker item={item} initialSeasonIndex={initialSeasonIndex} />
          )}
          {!isOffline && <SimilarItems item={item} className='mt-4' />}
        </View>
      </ParallaxScrollView>
    </OfflineModeProvider>
  );
};

export default page;
