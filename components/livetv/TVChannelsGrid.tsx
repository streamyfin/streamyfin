import type {
  BaseItemDto,
  BaseItemDtoQueryResult,
} from "@jellyfin/sdk/lib/generated-client";
import { getLiveTvApi } from "@jellyfin/sdk/lib/utils/api";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  TVFocusGuideView,
  View,
  type ViewInstance,
} from "react-native";
import { Text } from "@/components/common/Text";
import { TVButton } from "@/components/tv/TVButton";
import { TV_CHANNEL_GRID_PAGE_SIZE } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { usePlayMedia } from "@/hooks/usePlayMedia";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { TVChannelCard } from "./TVChannelCard";
import { TVGuidePageNavigation } from "./TVGuidePageNavigation";
import { useLostGridFocus } from "./useLostGridFocus";

const HORIZONTAL_PADDING = 60;
const GRID_GAP = 16;

const countPages = ({ TotalRecordCount, Items }: BaseItemDtoQueryResult) =>
  Math.ceil(
    (TotalRecordCount ?? Items?.length ?? 0) / TV_CHANNEL_GRID_PAGE_SIZE,
  );

export const TVChannelsGrid: React.FC = () => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const insets = useSafeAreaInsets();
  const playMedia = usePlayMedia();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  // Zero is an answer too, an empty lineup: undefined until the server gave one.
  const [{ page, lastKnownTotalPages }, setPagination] = useState<{
    page: number;
    lastKnownTotalPages?: number;
  }>({ page: 1 });
  const [retryStarted, setRetryStarted] = useState(false);
  const [retryFocused, setRetryFocused] = useState(false);
  const retryDestination = useRef<ViewInstance>(null);
  const startIndex = (page - 1) * TV_CHANNEL_GRID_PAGE_SIZE;

  const {
    data,
    isLoading,
    isPlaceholderData,
    isLoadingError,
    isRefetchError,
    fetchStatus,
    refetch,
  } = useQuery({
    queryKey: ["livetv", "channels-grid", api?.basePath, user?.Id, page],
    queryFn: async ({ signal }) => {
      if (!api || !user?.Id) return null;
      const res = await getLiveTvApi(api).getLiveTvChannels(
        {
          startIndex,
          limit: TV_CHANNEL_GRID_PAGE_SIZE,
          enableFavoriteSorting: true,
          userId: user.Id,
          addCurrentProgram: false,
          enableUserData: false,
          enableImageTypes: ["Primary"],
        },
        { signal },
      );
      return res.data;
    },
    enabled: !!api && !!user?.Id,
    placeholderData: keepPreviousData,
    // A page cached before the lineup changed still counts the old pages.
    staleTime: ({ state }) =>
      lastKnownTotalPages !== undefined &&
      state.data &&
      countPages(state.data) !== lastKnownTotalPages
        ? 0
        : 5 * 60 * 1000, // 5 minutes
  });

  const channels = data?.Items ?? [];
  const hasChannels = channels.length > 0;
  const pageLoaded = !!data && !isPlaceholderData;
  // A focused Retry stays until the first card has the focus, also when the
  // page recovers without a press, after a reconnection.
  const showRetry =
    isLoadingError ||
    (pageLoaded && !hasChannels) ||
    (retryStarted && !pageLoaded) ||
    retryFocused;
  const retryInProgress = showRetry && fetchStatus !== "idle";
  const totalPages = data ? countPages(data) : lastKnownTotalPages;

  // The lineup can shrink between two pages, leaving this one past the end.
  // A cached page can say so from before the lineup grew: only a refresh that
  // went through counts, not one in flight, waiting for the network or failed.
  const lastPage = Math.max(totalPages ?? 1, 1);
  if (
    pageLoaded &&
    fetchStatus === "idle" &&
    !isRefetchError &&
    page > lastPage
  ) {
    if (!retryFocused) setRetryStarted(false);
    setPagination({ page: lastPage, lastKnownTotalPages: totalPages });
  }

  const { focusLost, gridFocusProps, clearLostFocus } = useLostGridFocus(
    hasChannels && !isPlaceholderData ? page : null,
  );

  const changePage = (nextPage: number) => {
    setRetryStarted(false);
    setRetryFocused(false);
    setPagination({ page: nextPage, lastKnownTotalPages: totalPages });
  };

  const retryPage = () => {
    // An empty result keeps Retry on screen, so it has to ask again.
    if (fetchStatus !== "idle" || (pageLoaded && hasChannels)) return;
    setRetryStarted(true);
    void refetch({ cancelRefetch: false });
  };

  useEffect(() => {
    if (!pageLoaded || !retryFocused || !hasChannels) return;
    const frame = requestAnimationFrame(() =>
      requestTVFocus(retryDestination.current),
    );
    return () => cancelAnimationFrame(frame);
  }, [pageLoaded, retryFocused, hasChannels]);

  const setRetryDestination = useCallback((view: ViewInstance | null) => {
    retryDestination.current = view;
  }, []);

  const handleChannelPress = useCallback(
    (channel: BaseItemDto) => {
      if (!channel.Id) return;
      void playMedia({ itemId: channel.Id, offline: false }, { item: channel });
    },
    [playMedia],
  );

  return (
    // When the focused card goes, this guide takes the focus back on Android TV,
    // which would otherwise focus the first tab and open it.
    <TVFocusGuideView
      autoFocus={Platform.OS === "android"}
      style={styles.container}
    >
      <View
        onFocusCapture={clearLostFocus}
        style={{
          marginLeft: insets.left + HORIZONTAL_PADDING,
          marginRight: insets.right + HORIZONTAL_PADDING,
        }}
      >
        <TVGuidePageNavigation
          currentPage={page}
          totalPages={Math.max(page, totalPages ?? 1)}
          extendFocusArea
          takesFocus={focusLost && !showRetry}
          onPrevious={() => changePage(page - 1)}
          onNext={() => changePage(page + 1)}
        />
      </View>
      {isRefetchError && (
        <Text style={[styles.refreshError, { fontSize: typography.callout }]}>
          {t("live_tv.channels_refresh_failed")}
        </Text>
      )}
      <View style={styles.container}>
        {showRetry && !pageLoaded ? null : isLoading || isPlaceholderData ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size='large' color='#FFFFFF' />
          </View>
        ) : channels.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Text style={[styles.emptyText, { fontSize: typography.body }]}>
              {t("live_tv.no_channels")}
            </Text>
          </View>
        ) : (
          <TVFocusGuideView {...gridFocusProps} style={styles.container}>
            <ScrollView
              key={page}
              style={styles.container}
              contentContainerStyle={[
                styles.contentContainer,
                {
                  paddingLeft: insets.left + HORIZONTAL_PADDING,
                  paddingRight: insets.right + HORIZONTAL_PADDING,
                  paddingBottom: insets.bottom + 60,
                },
              ]}
              showsVerticalScrollIndicator={false}
            >
              <View style={styles.grid}>
                {channels.map((channel, index) => (
                  <TVChannelCard
                    key={channel.Id ?? index}
                    channel={channel}
                    api={api}
                    refSetter={index === 0 ? setRetryDestination : undefined}
                    onPress={() => handleChannelPress(channel)}
                  />
                ))}
              </View>
            </ScrollView>
          </TVFocusGuideView>
        )}
        {showRetry && (
          <View
            pointerEvents='box-none'
            style={[
              StyleSheet.absoluteFill,
              styles.retryContainer,
              {
                paddingLeft: insets.left + HORIZONTAL_PADDING,
                paddingRight: insets.right + HORIZONTAL_PADDING,
              },
            ]}
          >
            {/* The centered button is under neither the tabs nor the paging row. */}
            <TVFocusGuideView
              autoFocus
              onFocusCapture={clearLostFocus}
              style={styles.retryFocusArea}
            >
              <TVButton
                variant='secondary'
                onPress={retryPage}
                hasTVPreferredFocus={focusLost}
                onFocus={() => setRetryFocused(true)}
                onBlur={() => setRetryFocused(false)}
              >
                <Text style={{ fontSize: typography.body }}>
                  {t("home.retry")}
                </Text>
              </TVButton>
            </TVFocusGuideView>
            {retryInProgress && (
              <ActivityIndicator
                accessible
                accessibilityRole='progressbar'
                accessibilityState={{ busy: true }}
                color='#FFFFFF'
              />
            )}
          </View>
        )}
      </View>
    </TVFocusGuideView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  contentContainer: {
    paddingTop: 24,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-start",
    gap: GRID_GAP,
    overflow: "visible",
    paddingVertical: 10, // Extra padding for focus scale animation
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  emptyContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  retryContainer: {
    gap: 12,
  },
  retryFocusArea: {
    alignItems: "center",
  },
  emptyText: {
    color: "rgba(255, 255, 255, 0.6)",
  },
  refreshError: {
    textAlign: "center",
    color: "rgba(255, 255, 255, 0.6)",
  },
});
