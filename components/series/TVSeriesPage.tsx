import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getShowApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import { useSegments } from "expo-router";
import { useAtom, useAtomValue } from "jotai";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ScrollView,
  type ScrollViewInstance,
  TVFocusGuideView,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { ItemImage } from "@/components/common/ItemImage";
import { Text } from "@/components/common/Text";
import { getItemNavigation } from "@/components/common/TouchableItemRouter";
import { SeerrRequestIcon } from "@/components/seerr/SeerrRequestIcon";
import { episodeRowState } from "@/components/series/episodeRowState";
import { seasonIndexAtom } from "@/components/series/SeasonPicker";
import { TVEpisodeList } from "@/components/series/TVEpisodeList";
import { TVSeriesHeader } from "@/components/series/TVSeriesHeader";
import { TVSimilarItems } from "@/components/TVSimilarItems";
import { TVButton } from "@/components/tv/TVButton";
import { TVCastCrewText } from "@/components/tv/TVCastCrewText";
import { TVFavoriteButton } from "@/components/tv/TVFavoriteButton";
import {
  TV_DETAIL_HEADER_MIN_HEIGHT_RATIO,
  TV_DETAIL_POSTER_WIDTH_RATIO,
} from "@/constants/TVDetailLayout";
import { TVSheetTiming } from "@/constants/TVSheet";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSeerrIssueTarget } from "@/hooks/useSeerrIssueTarget";
import { useSeerrSeriesRequest } from "@/hooks/useSeerrSeriesRequest";
import { useShuffleQueue } from "@/hooks/useShuffleQueue";
import { useTVIssueModal } from "@/hooks/useTVIssueModal";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVModalOpener } from "@/hooks/useTVModalOpener";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { useTVSeriesSeasonModal } from "@/hooks/useTVSeriesSeasonModal";
import { useTVThemeMusic } from "@/hooks/useTVThemeMusic";
import { useDownload } from "@/providers/DownloadProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import type { TVOptionItem } from "@/utils/atoms/tvOptionModal";
import { tvSeriesSeasonModalAtom } from "@/utils/atoms/tvSeriesSeasonModal";
import {
  buildOfflineSeasons,
  downloadsKeyPart,
  getDownloadedEpisodesForSeason,
} from "@/utils/downloads/offline-series";
import { episodeCode } from "@/utils/episodeLabel";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";
import { seasonHeading, seasonLabel } from "@/utils/seasonLabel";
import { replacementSeason } from "@/utils/seasonSelection";
import { getSeriesPlaybackTarget } from "@/utils/seriesPlaybackTarget";

const HORIZONTAL_PADDING = scaleSize(80);
const TOP_PADDING = scaleSize(140);
const SCALE_PADDING = scaleSize(20);
// The row holds up to five buttons; an unbounded play or season label would
// push the trailing controls out of the column and over the poster.
const ACTION_LABEL_MAX_WIDTH = scaleSize(280);

interface TVSeriesPageProps {
  item: BaseItemDto;
  allEpisodes?: BaseItemDto[];
  isLoading?: boolean;
  /** Season to open from the ?seasonIndex= deep-link param. */
  initialSeasonIndex?: number;
}

export const TVSeriesPage: React.FC<TVSeriesPageProps> = ({
  item,
  allEpisodes = [],
  isLoading: _isLoading,
  initialSeasonIndex,
}) => {
  const typography = useScaledTVTypography();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const router = useRouter();
  const segments = useSegments();
  const from = (segments as string[])[2] || "(home)";
  const isOffline = useOfflineMode();
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { getDownloadedItems, refreshKey } = useDownload();
  const { showSeasonModal } = useTVSeriesSeasonModal();
  const { showItemActions } = useTVItemActionModal();
  const { showIssueModal } = useTVIssueModal();
  const { target: issueTarget } = useSeerrIssueTarget(item);
  const { startShuffle } = useShuffleQueue();
  const requestMore = useSeerrSeriesRequest(item);
  const { showOptions } = useTVOptionModal();
  const seasonModalState = useAtomValue(tvSeriesSeasonModalAtom);
  const isSeasonModalVisible = seasonModalState !== null;

  // Auto-play theme music (handles fade in/out and cleanup)
  useTVThemeMusic(item.Id);

  // Season state (the selected index is resolved below, once seasons load)
  const [seasonIndexState, setSeasonIndexState] = useAtom(seasonIndexAtom);

  // Focus guide refs (using useState to trigger re-renders when refs are set)
  const [playButtonRef, setPlayButtonRef] = useState<ViewInstance | null>(null);

  // Hand the focus back to the play button once the season modal's route has
  // left the screen. A preferred-focus flip in the commit that re-enables the
  // button is dropped, so the request waits for the route instead.
  const seasonModalWasOpen = useRef(false);
  useEffect(() => {
    if (isSeasonModalVisible) {
      seasonModalWasOpen.current = true;
      return;
    }
    if (!seasonModalWasOpen.current) return;
    seasonModalWasOpen.current = false;
    const timer = setTimeout(
      () => requestTVFocus(playButtonRef),
      TVSheetTiming.focusReturnDelayMs,
    );
    return () => clearTimeout(timer);
  }, [isSeasonModalVisible, playButtonRef]);
  const [firstEpisodeRef, setFirstEpisodeRef] = useState<ViewInstance | null>(
    null,
  );

  // ScrollView ref for page scrolling
  const mainScrollRef = useRef<ScrollViewInstance>(null);
  // ScrollView ref for scrolling back
  const episodeListRef = useRef<ScrollViewInstance>(null);
  const [focusedCount, setFocusedCount] = useState(0);
  const prevFocusedCount = useRef(0);

  // Track focus count for episode list
  useEffect(() => {
    prevFocusedCount.current = focusedCount;
  }, [focusedCount]);

  const handleEpisodeFocus = useCallback(() => {
    setFocusedCount((c) => c + 1);
  }, []);

  const handleEpisodeBlur = useCallback(() => {
    setFocusedCount((c) => Math.max(0, c - 1));
  }, []);

  // Fetch seasons
  const seasonsQuery = useQuery({
    queryKey: [
      "seasons",
      item.Id,
      isOffline,
      downloadsKeyPart(isOffline, refreshKey),
    ],
    queryFn: async () => {
      if (isOffline) {
        return buildOfflineSeasons(getDownloadedItems(), item.Id!);
      }
      if (!api || !user?.Id || !item.Id) return [];

      const response = await getShowApi(api).getSeasons({
        seriesId: item.Id,
        userId: user.Id,
        fields: ["ItemCounts", "PrimaryImageAspectRatio"],
      });
      return response.data.Items || [];
    },
    staleTime: isOffline ? Infinity : 60 * 1000,
    refetchInterval: !isOffline ? 60 * 1000 : undefined,
    enabled: isOffline || (!!api && !!user?.Id && !!item.Id),
  });
  const { data: seasons = [] } = seasonsQuery;

  // Resolve which season is showing. A series may have no season 1 at all
  // (specials-only, or seasons starting at 2+), so the default must come from
  // the seasons the series actually has — otherwise the page shows "Season 1"
  // and no episodes.
  const selectedSeasonIndex = useMemo(() => {
    const remembered = seasonIndexState[item.Id ?? ""];
    if (remembered !== undefined && remembered !== null) {
      // A remembered season that is gone (offline: its last downloaded
      // episode was deleted) would show its name over an empty row.
      return replacementSeason(seasons, remembered) ?? remembered;
    }

    if (
      Number.isFinite(initialSeasonIndex) &&
      seasons.some((s: BaseItemDto) => s.IndexNumber === initialSeasonIndex)
    ) {
      return initialSeasonIndex as number;
    }

    // Same fallback convention as SeasonDropdown: season 1, then season 0
    // (specials), then whatever the first season is.
    const season1 = seasons.find((s: BaseItemDto) => s.IndexNumber === 1);
    const season0 = seasons.find((s: BaseItemDto) => s.IndexNumber === 0);
    return (season1 ?? season0 ?? seasons[0])?.IndexNumber ?? 1;
  }, [seasonIndexState, item.Id, initialSeasonIndex, seasons]);

  // Get selected season ID
  const selectedSeasonId = useMemo(() => {
    const season = seasons.find(
      (s: BaseItemDto) =>
        s.IndexNumber === selectedSeasonIndex ||
        s.Name === String(selectedSeasonIndex),
    );
    return season?.Id ?? null;
  }, [seasons, selectedSeasonIndex]);

  // Get selected season number for offline mode
  const selectedSeasonNumber = useMemo(() => {
    if (!isOffline) return null;
    const season = seasons.find(
      (s: BaseItemDto) =>
        s.IndexNumber === selectedSeasonIndex ||
        s.Name === String(selectedSeasonIndex),
    );
    return season?.IndexNumber ?? null;
  }, [isOffline, seasons, selectedSeasonIndex]);

  // The season an issue report carries: only a numbered season that is in the
  // loaded list. While the list is loading, after a failed/empty query, or for
  // an unnumbered season (e.g. a remembered "Season Unknown"), the selection
  // falls back to a default or a name and must not be sent as a season. Season
  // 0 (specials) is valid and kept.
  const reportSeasonNumber = useMemo(() => {
    if (seasonsQuery.isLoading || typeof selectedSeasonIndex !== "number") {
      return undefined;
    }
    return seasons.some((season) => season.IndexNumber === selectedSeasonIndex)
      ? selectedSeasonIndex
      : undefined;
  }, [seasonsQuery.isLoading, seasons, selectedSeasonIndex]);

  // Fetch episodes for selected season
  const episodesQuery = useQuery({
    queryKey: [
      "episodes",
      item.Id,
      isOffline ? selectedSeasonNumber : selectedSeasonId,
      isOffline,
      downloadsKeyPart(isOffline, refreshKey),
    ],
    queryFn: async () => {
      if (isOffline) {
        return getDownloadedEpisodesForSeason(
          getDownloadedItems(),
          item.Id!,
          selectedSeasonNumber!,
        );
      }
      if (!api || !user?.Id || !item.Id || !selectedSeasonId) return [];

      const res = await getShowApi(api).getEpisodes({
        seriesId: item.Id,
        userId: user.Id,
        seasonId: selectedSeasonId,
        enableUserData: true,
        fields: ["MediaSources", "MediaStreams", "Overview", "Trickplay"],
      });
      return res.data.Items || [];
    },
    staleTime: isOffline ? Infinity : 60 * 1000,
    refetchInterval: !isOffline ? 60 * 1000 : undefined,
    enabled: isOffline
      ? !!item.Id && selectedSeasonNumber !== null
      : !!api && !!user?.Id && !!item.Id && !!selectedSeasonId,
  });
  const episodesForSeason = episodesQuery.data ?? [];
  const episodeRow = episodeRowState(seasonsQuery, episodesQuery);

  // Find next unwatched episode
  const nextUnwatchedEpisode = useMemo(
    () => getSeriesPlaybackTarget(allEpisodes),
    [allEpisodes],
  );

  // Get season name for button
  const selectedSeasonName = useMemo(
    () => seasonHeading(t, seasonsQuery.data, selectedSeasonIndex),
    [seasonsQuery.data, selectedSeasonIndex, t],
  );

  const handlePersonPress = useCallback(
    (personId: string) => {
      // The id comes from the server: encoded, it stays one path segment
      // whatever it contains.
      router.push(`/(auth)/persons/${encodeURIComponent(personId)}`);
    },
    [router],
  );

  // Handle episode press
  const handleEpisodePress = useCallback(
    (episode: BaseItemDto) => {
      const navigation = getItemNavigation(episode, from);
      router.push(navigation as any);
    },
    [from, router],
  );

  // Handle play next episode
  const handlePlayNextEpisode = useCallback(() => {
    if (nextUnwatchedEpisode) {
      const navigation = getItemNavigation(nextUnwatchedEpisode, from);
      router.push(navigation as any);
    }
  }, [nextUnwatchedEpisode, from, router]);

  // Handle shuffle: let the user pick the pool (current season vs the whole
  // series) via an option sheet, then build a randomized queue and start
  // playing the first entry. usePlaybackManager then walks the shuffled order.
  const handleShuffle = useCallback(() => {
    if (!item.Id || allEpisodes.length === 0) return;

    // A single-season series has no "season vs series" distinction — shuffle
    // the whole thing without prompting.
    if (seasons.length <= 1) {
      startShuffle(allEpisodes, { isOffline });
      return;
    }

    const options: TVOptionItem<"season" | "series">[] = [];
    if (episodesForSeason.length > 0) {
      options.push({
        label: selectedSeasonName ?? "",
        sublabel: t("player.episode_count", {
          count: episodesForSeason.length,
        }),
        value: "season",
        selected: false,
      });
    }
    options.push({
      label: t("player.entire_series"),
      sublabel: t("player.episode_count", { count: allEpisodes.length }),
      value: "series",
      selected: false,
    });

    showOptions({
      title: t("player.shuffle"),
      options,
      // onSelect navigates to the player, so run it after the sheet dismisses.
      deferApplyUntilDismissed: true,
      onSelect: (value: "season" | "series") => {
        if (!item.Id) return;
        const pool = value === "season" ? episodesForSeason : allEpisodes;
        startShuffle(pool, { isOffline });
      },
    });
  }, [
    item.Id,
    allEpisodes,
    episodesForSeason,
    seasons.length,
    selectedSeasonName,
    isOffline,
    startShuffle,
    showOptions,
    t,
  ]);

  const shuffleOpener = useTVModalOpener({ onPress: handleShuffle });

  // Handle season selection
  const handleSeasonSelect = useCallback(
    (seasonIdx: number) => {
      if (!item.Id) return;
      setSeasonIndexState((prev) => ({
        ...prev,
        [item.Id!]: seasonIdx,
      }));
    },
    [item.Id, setSeasonIndexState],
  );

  // Season options for the modal
  const seasonOptions = useMemo(() => {
    return seasons.map((season: BaseItemDto) => ({
      label: seasonLabel(t, season.Name, season.IndexNumber),
      value: season.IndexNumber ?? 0,
      selected:
        season.IndexNumber === selectedSeasonIndex ||
        season.Name === String(selectedSeasonIndex),
    }));
  }, [seasons, selectedSeasonIndex, t]);

  // Open season modal
  const handleOpenSeasonModal = useCallback(() => {
    if (!item.Id) return;
    showSeasonModal({
      seasons: seasonOptions,
      selectedSeasonIndex,
      itemId: item.Id,
      onSeasonSelect: handleSeasonSelect,
    });
  }, [
    item.Id,
    seasonOptions,
    selectedSeasonIndex,
    handleSeasonSelect,
    showSeasonModal,
  ]);

  // Get play button text
  const playButtonText = useMemo(() => {
    if (!nextUnwatchedEpisode) return t("common.play");

    const hasProgress =
      (nextUnwatchedEpisode.UserData?.PlaybackPositionTicks ?? 0) > 0;

    return [
      t(hasProgress ? "home.continue" : "common.play"),
      episodeCode(nextUnwatchedEpisode, ":"),
    ]
      .filter(Boolean)
      .join(" ");
  }, [nextUnwatchedEpisode, t]);

  if (!item) return null;

  return (
    <View style={{ flex: 1, backgroundColor: "#000000" }}>
      {/* Full-screen backdrop */}
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
        }}
      >
        <ItemImage
          kind='backdrop'
          item={item}
          width={windowWidth}
          height={windowHeight}
          style={{ width: "100%", height: "100%" }}
        />
        {/* Gradient overlays for readability */}
        <LinearGradient
          colors={["transparent", "rgba(0,0,0,0.7)", "rgba(0,0,0,0.95)"]}
          locations={[0, 0.5, 1]}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: "70%",
          }}
        />
        <LinearGradient
          colors={["rgba(0,0,0,0.8)", "transparent"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0.6, y: 0 }}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: "60%",
          }}
        />
      </View>

      {/* Main content */}
      <ScrollView
        ref={mainScrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingTop: insets.top + TOP_PADDING,
          paddingHorizontal: insets.left + HORIZONTAL_PADDING,
          paddingBottom: insets.bottom + scaleSize(60),
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Top section - Content + Poster */}
        <View
          style={{
            flexDirection: "row",
            minHeight: windowHeight * TV_DETAIL_HEADER_MIN_HEIGHT_RATIO,
          }}
        >
          {/* Left side - Content */}
          <View style={{ flex: 1, justifyContent: "center" }}>
            <TVSeriesHeader item={item} />

            {/* Action buttons */}
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: scaleSize(16),
                marginTop: scaleSize(32),
              }}
            >
              <TVButton
                onPress={handlePlayNextEpisode}
                hasTVPreferredFocus
                disabled={isSeasonModalVisible}
                variant='primary'
                refSetter={setPlayButtonRef}
              >
                <Ionicons
                  name='play'
                  size={scaleSize(28)}
                  color='#000000'
                  style={{ marginRight: scaleSize(10) }}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: typography.callout,
                    fontWeight: "bold",
                    color: "#000000",
                    maxWidth: ACTION_LABEL_MAX_WIDTH,
                  }}
                >
                  {playButtonText}
                </Text>
              </TVButton>

              {seasons.length > 1 && (
                <TVButton
                  onPress={handleOpenSeasonModal}
                  disabled={isSeasonModalVisible}
                  variant='glass'
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: typography.callout,
                      fontWeight: "bold",
                      color: "#FFFFFF",
                      marginRight: scaleSize(10),
                      maxWidth: ACTION_LABEL_MAX_WIDTH,
                    }}
                  >
                    {selectedSeasonName}
                  </Text>
                  <Ionicons
                    name='chevron-down'
                    size={scaleSize(28)}
                    color='#FFFFFF'
                  />
                </TVButton>
              )}

              {allEpisodes.length > 1 && (
                <TVButton
                  refSetter={shuffleOpener.ref}
                  hasTVPreferredFocus={shuffleOpener.hasTVPreferredFocus}
                  onPress={shuffleOpener.onPress}
                  disabled={isSeasonModalVisible}
                  variant='primary'
                >
                  <Ionicons
                    name='shuffle'
                    size={scaleSize(28)}
                    color='#000000'
                    style={{ marginRight: scaleSize(10) }}
                  />
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: typography.callout,
                      fontWeight: "bold",
                      color: "#000000",
                      maxWidth: ACTION_LABEL_MAX_WIDTH,
                    }}
                  >
                    {t("player.shuffle")}
                  </Text>
                </TVButton>
              )}

              {requestMore && (
                <TVButton
                  onPress={requestMore}
                  disabled={isSeasonModalVisible}
                  variant='primary'
                >
                  <SeerrRequestIcon size={scaleSize(28)} color='#000000' />
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: typography.callout,
                      fontWeight: "bold",
                      color: "#000000",
                      marginLeft: scaleSize(10),
                      maxWidth: ACTION_LABEL_MAX_WIDTH,
                    }}
                  >
                    {t("seerr.request_more")}
                  </Text>
                </TVButton>
              )}

              {issueTarget && (
                <TVButton
                  variant='warning'
                  disabled={isSeasonModalVisible}
                  onPress={() =>
                    showIssueModal({
                      title: issueTarget.title,
                      mediaId: issueTarget.mediaId,
                      // Only a season resolved to a numbered entry in the
                      // loaded list: never the unresolved default (loading or
                      // failed query) or an unnumbered season's name.
                      seasonNumber: reportSeasonNumber,
                    })
                  }
                >
                  <Ionicons
                    name='warning-outline'
                    size={scaleSize(28)}
                    color='#FFFFFF'
                    style={{ marginRight: scaleSize(10) }}
                  />
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: typography.callout,
                      fontWeight: "bold",
                      color: "#FFFFFF",
                      maxWidth: ACTION_LABEL_MAX_WIDTH,
                    }}
                  >
                    {t("seerr.report_issue_button")}
                  </Text>
                </TVButton>
              )}

              <TVFavoriteButton item={item} disabled={isSeasonModalVisible} />
            </View>
          </View>

          {/* Right side - Poster */}
          <View
            style={{
              width: windowWidth * TV_DETAIL_POSTER_WIDTH_RATIO,
              marginLeft: scaleSize(50),
            }}
          >
            <View
              style={{
                aspectRatio: 2 / 3,
                borderRadius: scaleSize(16),
                overflow: "hidden",
                shadowColor: "#000",
                shadowOffset: { width: 0, height: 10 },
                shadowOpacity: 0.5,
                shadowRadius: 20,
              }}
            >
              <ItemImage
                kind='primary'
                item={item}
                width={windowWidth * TV_DETAIL_POSTER_WIDTH_RATIO}
                height={windowWidth * TV_DETAIL_POSTER_WIDTH_RATIO * 1.5}
                style={{ width: "100%", height: "100%" }}
              />
            </View>
          </View>
        </View>

        {/* Episodes section */}
        <View style={{ marginTop: scaleSize(40), overflow: "visible" }}>
          <Text
            style={{
              fontSize: typography.heading,
              fontWeight: "600",
              color: "#FFFFFF",
              marginBottom: scaleSize(24),
              marginLeft: SCALE_PADDING,
            }}
          >
            {/* A blank line while the seasons are unknown, so the row
                does not move when the name arrives. */}
            {selectedSeasonName ?? "\u00a0"}
          </Text>

          {/* Bidirectional focus guides - stacked together above the list */}
          {/* Downward: Play button → first episode */}
          {firstEpisodeRef && (
            <TVFocusGuideView
              destinations={[firstEpisodeRef]}
              style={{ height: 1, width: "100%" }}
            />
          )}
          {/* Upward: episodes → Play button */}
          {playButtonRef && (
            <TVFocusGuideView
              destinations={[playButtonRef]}
              style={{ height: 1, width: "100%" }}
            />
          )}

          <TVEpisodeList
            episodes={episodesForSeason}
            disabled={isSeasonModalVisible}
            onEpisodePress={handleEpisodePress}
            onEpisodeLongPress={showItemActions}
            onFocus={handleEpisodeFocus}
            onBlur={handleEpisodeBlur}
            scrollViewRef={episodeListRef}
            firstEpisodeRefSetter={setFirstEpisodeRef}
            emptyText={
              episodeRow === "failed"
                ? t("item_card.episodes_load_failed")
                : t("item_card.no_episodes_for_this_season")
            }
            isLoading={episodeRow === "loading"}
            horizontalPadding={HORIZONTAL_PADDING}
          />
        </View>

        {/* Credits lines - creators, directors, writers */}
        <TVCastCrewText
          people={item.People}
          onPersonPress={isOffline ? undefined : handlePersonPress}
          disabled={isSeasonModalVisible}
          style={{ marginTop: scaleSize(40), marginLeft: SCALE_PADDING }}
        />

        {!isOffline && (
          <TVSimilarItems
            item={item}
            disabled={isSeasonModalVisible}
            horizontalPadding={HORIZONTAL_PADDING}
            titleInset={SCALE_PADDING}
            style={{ marginTop: scaleSize(40), overflow: "visible" }}
          />
        )}
      </ScrollView>
    </View>
  );
};
