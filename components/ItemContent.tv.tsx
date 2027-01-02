import { Ionicons } from "@expo/vector-icons";
import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi, getShowApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  ScrollView,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { AwardsBadge } from "@/components/AwardsBadge";
import { type Bitrate, bitrateOptions } from "@/components/BitrateSelector";
import { ItemImage } from "@/components/common/ItemImage";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { getItemNavigation } from "@/components/common/TouchableItemRouter";
import { GenreTags } from "@/components/GenreTags";
import { OverviewText } from "@/components/OverviewText";
import { TVEpisodeList } from "@/components/series/TVEpisodeList";
import { TVSyncPlayButton } from "@/components/syncplay/TVSyncPlayButton";
import { TVSimilarItems } from "@/components/TVSimilarItems";
import {
  TVBackdrop,
  TVButton,
  TVCastCrewText,
  TVCastSection,
  TVCollectionsSection,
  TVFavoriteButton,
  TVMetadataBadges,
  TVOptionButton,
  TVPlayedButton,
  TVProgressBar,
  TVRefreshButton,
  TVSeriesNavigation,
  TVTechnicalDetails,
} from "@/components/tv";
import { useTVCast } from "@/components/tv/useTVCast";
import type { Track } from "@/components/video-player/controls/types";
import { Colors } from "@/constants/Colors";
import { LOGO_HEIGHT } from "@/constants/Images";
import {
  TV_DETAIL_EPISODE_WIDTH_RATIO,
  TV_DETAIL_HEADER_MIN_HEIGHT_RATIO,
  TV_DETAIL_POSTER_WIDTH_RATIO,
} from "@/constants/TVDetailLayout";
import { useScaledTVSizes } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useCompleteItemHandoff } from "@/hooks/useCompleteItemHandoff";
import useDefaultPlaySettings from "@/hooks/useDefaultPlaySettings";
import { useImageColorsReturn } from "@/hooks/useImageColorsReturn";
import { useItemCollections } from "@/hooks/useItemCollections";
import { usePlayMedia } from "@/hooks/usePlayMedia";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { useTVSubtitleModal } from "@/hooks/useTVSubtitleModal";
import { useTVThemeMusic } from "@/hooks/useTVThemeMusic";
import { useVersionItemState } from "@/hooks/useVersionItem";
import { useDownload } from "@/providers/DownloadProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { type Settings, useSettings } from "@/utils/atoms/settings";
import type { TVOptionItem } from "@/utils/atoms/tvOptionModal";
import { bitrateLabel, toBitrateRequest } from "@/utils/bitrate";
import { choosePlay, currentPlayChoice } from "@/utils/cast/playTarget";
import { episodeCode } from "@/utils/episodeLabel";
import {
  getItemImageUrl,
  getRelatedPosterUrl,
} from "@/utils/jellyfin/image/getItemImageUrl";
import { isPlayableItem } from "@/utils/jellyfin/media/isPlayableItem";
import { getPlayingRunTimeTicks } from "@/utils/jellyfin/mediaSourceVersion";
import { streamLanguageName } from "@/utils/jellyfin/trackLabel";
import {
  type TrackPicks,
  tracksOnVersion,
} from "@/utils/jellyfin/tracksOnVersion";
import { playWithCompleteItem } from "@/utils/nativePlayer/playWithCompleteItem";
import { scaleSize } from "@/utils/scaleSize";
import { rememberSeriesTrackFromRow } from "@/utils/seriesTrackMemory";
import { savedSubtitleFiles } from "@/utils/subtitles/savedSubtitles";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import {
  buildAudioMenu,
  buildSubtitleMenu,
  type TrackMenuRow,
} from "@/utils/subtitles/trackMenu";
import { formatDuration, runtimeTicksToMinutes } from "@/utils/time";

// One array for "no collections", so the memoized section is not handed a new
// one on every render.
const EMPTY_COLLECTIONS: BaseItemDto[] = [];

export type SelectedOptions = {
  bitrate: Bitrate;
  mediaSource: MediaSourceInfo | undefined;
  audioIndex: number | undefined;
  subtitleIndex: number;
  /** The file of a subtitle saved on this device, when one is picked. */
  subtitlePath?: string;
};

interface ItemContentTVProps {
  item?: BaseItemDto | null;
  itemWithSources?: BaseItemDto | null;
  isLoading?: boolean;
}

/** The options moved to `mediaSource`, with the tracks picked by hand. */
const onVersion = (
  options: SelectedOptions,
  item: BaseItemDto,
  mediaSource: MediaSourceInfo,
  settings: Settings | null,
  picks: TrackPicks,
): SelectedOptions => ({
  ...options,
  mediaSource,
  ...tracksOnVersion(item, mediaSource, settings, picks),
  // A subtitle saved on this device belongs to the item, not to one of its
  // versions.
  ...(options.subtitlePath && { subtitleIndex: options.subtitleIndex }),
});

// Export as both ItemContentTV (for direct requires) and ItemContent (for platform-resolved imports)
export const ItemContentTV: React.FC<ItemContentTVProps> = React.memo(
  ({ item, itemWithSources }) => {
    const typography = useScaledTVTypography();
    const sizes = useScaledTVSizes();
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    // The box the page draws the item's picture in, see the right-hand column.
    const detailImageWidth =
      item?.Type === "Episode"
        ? windowWidth * TV_DETAIL_EPISODE_WIDTH_RATIO
        : windowWidth * TV_DETAIL_POSTER_WIDTH_RATIO;
    const detailImageHeight =
      item?.Type === "Episode"
        ? (detailImageWidth * 9) / 16
        : (detailImageWidth * 3) / 2;
    const [api] = useAtom(apiAtom);
    const [user] = useAtom(userAtom);
    const isOffline = useOfflineMode();
    const { enabled: inSyncPlayGroup } = useSyncPlay();
    const { getDownloadedItemById } = useDownload();
    // A download pins the tracks it was pulled with, and only the record knows
    // them: resolving against the server media source hands back an index for a
    // stream the local file may not contain.
    const downloadedTracks =
      isOffline && item?.Id
        ? getDownloadedItemById(item.Id)?.userData
        : undefined;
    const { settings } = useSettings();
    const insets = useSafeAreaInsets();
    const router = useRouter();
    const { showItemActions } = useTVItemActionModal();
    const { t } = useTranslation();
    const queryClient = useQueryClient();

    const _itemColors = useImageColorsReturn({ item });

    // Auto-play theme music (handles fade in/out and cleanup)
    useTVThemeMusic(item?.Id);

    // State for first episode card ref (used for focus guide)
    const [_firstEpisodeRef, setFirstEpisodeRef] =
      useState<ViewInstance | null>(null);

    // Fetch season episodes for episodes
    const { data: seasonEpisodes = [] } = useQuery({
      queryKey: ["episodes", item?.SeasonId],
      queryFn: async () => {
        if (!api || !user?.Id || !item?.SeriesId || !item?.SeasonId) return [];
        const res = await getShowApi(api).getEpisodes({
          seriesId: item.SeriesId,
          userId: user.Id,
          seasonId: item.SeasonId,
          enableUserData: true,
          fields: ["MediaSources", "Overview"],
        });
        return res.data.Items || [];
      },
      enabled:
        !!api &&
        !!user?.Id &&
        !!item?.SeriesId &&
        !!item?.SeasonId &&
        item?.Type === "Episode",
    });

    // Collections the item belongs to. A downloaded item has no server to
    // ask, and a Program is not a library item.
    const { data: collections = EMPTY_COLLECTIONS } = useItemCollections(
      item?.Id,
      !isOffline && item?.Type !== "Program",
    );

    const [selectedOptions, setSelectedOptions] = useState<
      SelectedOptions | undefined
    >(undefined);
    // The tracks picked by hand, each with the version it was picked on: a
    // default is not a choice, so only these follow a version change.
    const picks = useRef<TrackPicks>({});

    // On Jellyfin 12 each version keeps its own resume point and played
    // state, so those read the selected version's UserData.
    const { versionItem, isPending: isVersionPending } = useVersionItemState(
      item,
      itemWithSources?.MediaSources,
      selectedOptions?.mediaSource?.Id,
    );
    const userData = versionItem?.UserData;
    // A version's resume point is against its own runtime.
    const runTimeTicks = item
      ? getPlayingRunTimeTicks(item, versionItem)
      : undefined;

    const {
      defaultAudioIndex,
      defaultBitrate,
      defaultMediaSource,
      defaultSubtitleIndex,
    } = useDefaultPlaySettings(itemWithSources ?? item, settings);

    const logoUrl = useMemo(
      () =>
        getItemImageUrl(api, item, "logo", {
          height: LOGO_HEIGHT,
        }),
      [api, item],
    );

    // Set default play options. The same item loaded again, with a subtitle
    // just downloaded for one, keeps what was picked by hand instead.
    const lastDefaultSource = useRef(defaultMediaSource);
    useEffect(() => {
      const before = lastDefaultSource.current;
      lastDefaultSource.current = defaultMediaSource;
      const isReload =
        !!before &&
        before !== defaultMediaSource &&
        before.Id === defaultMediaSource?.Id;
      const reloadedSources = isReload
        ? itemWithSources?.MediaSources
        : undefined;
      if (!reloadedSources) picks.current = {};
      const picked = picks.current;
      setSelectedOptions((prev) => {
        const reloaded = reloadedSources?.find(
          (source) => source.Id === prev?.mediaSource?.Id,
        );
        if (prev && item && reloaded) {
          return onVersion(prev, item, reloaded, settings, picked);
        }
        return {
          bitrate: defaultBitrate,
          mediaSource: defaultMediaSource ?? undefined,
          subtitleIndex:
            downloadedTracks?.subtitleStreamIndex ?? defaultSubtitleIndex ?? -1,
          audioIndex: downloadedTracks?.audioStreamIndex ?? defaultAudioIndex,
        };
      });
    }, [
      defaultAudioIndex,
      defaultBitrate,
      defaultSubtitleIndex,
      defaultMediaSource,
      downloadedTracks,
    ]);

    const playMedia = usePlayMedia();
    // Play hands the player the page's complete item, waiting for it when it has not arrived.
    const { handoffItem, loadCompleteItem } = useCompleteItemHandoff(
      item,
      itemWithSources,
      versionItem,
      isOffline,
    );
    // True while a Play waits for that item. A press meanwhile is dropped, not the button disabled, which would
    // hand its focus to a neighbour; the page shows nothing different on TV.
    const playWaiting = useRef(false);
    // True while the page is mounted: a Play that waited for the item drops once the user has left.
    const pageOpen = useRef(true);
    useEffect(() => {
      pageOpen.current = true;
      return () => {
        pageOpen.current = false;
      };
    }, []);

    const navigateToPlayer = useCallback(
      async (playbackPosition: string) => {
        if (!item || !selectedOptions || playWaiting.current) return;

        // The chooser clears the shuffle queue, resets the auto-play chain
        // and routes to the native player (default on tvOS 26+) or the JS
        // route.
        const positionTicks = Number(playbackPosition);
        choosePlay();
        const choice = currentPlayChoice();
        playWaiting.current = true;
        // Once per press: from the end of the wait, the flag belongs to the next one.
        let waiting = true;
        const endWait = () => {
          if (waiting) playWaiting.current = false;
          waiting = false;
        };
        try {
          await playWithCompleteItem(
            (request, options) => {
              // The wait is over: the player lets the newest press win from here.
              endWait();
              return playMedia(request, options);
            },
            {
              itemId: item.Id!,
              audioIndex: selectedOptions.audioIndex,
              subtitleIndex: selectedOptions.subtitleIndex,
              subtitlePath: selectedOptions.subtitlePath,
              mediaSourceId: selectedOptions.mediaSource?.Id ?? undefined,
              bitrateValue: toBitrateRequest(selectedOptions.bitrate),
              offline: isOffline,
              playbackPositionTicks: Number.isFinite(positionTicks)
                ? positionTicks
                : 0,
            },
            {
              item: handoffItem ?? item,
              itemIsComplete: !!itemWithSources,
              loadCompleteItem,
            },
            choice,
            () => pageOpen.current,
          );
        } finally {
          endWait();
        }
      },
      [
        item,
        selectedOptions,
        isOffline,
        playMedia,
        handoffItem,
        itemWithSources,
        loadCompleteItem,
      ],
    );

    const handlePlay = () => {
      // While the selected version's own resume point is on its way, the one
      // in hand is the primary version's. The press is dropped rather than
      // the button disabled, which would hand its focus to a neighbour.
      if (!item || !selectedOptions || isVersionPending || playWaiting.current)
        return;

      const hasPlaybackProgress = (userData?.PlaybackPositionTicks ?? 0) > 0;

      // With the resume dialog turned off in settings, an in-progress item
      // resumes right away instead of asking resume-or-restart.
      if (hasPlaybackProgress && !settings.showResumeDialog) {
        void navigateToPlayer(
          userData?.PlaybackPositionTicks?.toString() ?? "0",
        );
        return;
      }

      if (hasPlaybackProgress) {
        Alert.alert(
          t("item_card.resume_playback"),
          t("item_card.resume_playback_description"),
          [
            {
              text: t("common.cancel"),
              style: "cancel",
            },
            {
              text: t("item_card.play_from_start"),
              onPress: () => void navigateToPlayer("0"),
            },
            {
              text: t("item_card.continue_from", {
                time: formatDuration(userData?.PlaybackPositionTicks),
              }),
              onPress: () =>
                void navigateToPlayer(
                  userData?.PlaybackPositionTicks?.toString() ?? "0",
                ),
              isPreferred: true,
            },
          ],
        );
      } else {
        void navigateToPlayer("0");
      }
    };

    // TV Option Modal hook for quality, audio, media source selectors
    const { showOptions } = useTVOptionModal();

    // TV Subtitle Modal hook
    const { showSubtitleModal } = useTVSubtitleModal();

    // State for first actor card ref (used for focus guide)
    const [_firstActorCardRef, setFirstActorCardRef] =
      useState<ViewInstance | null>(null);

    /** Existing label format on this screen; kept so the menus read the same. */
    const tvTrackLabel = useCallback(
      (s: MediaStream) =>
        s.DisplayTitle ||
        `${streamLanguageName(s) || t("home.settings.subtitles.unknown_language")} (${s.Codec})`,
      [t],
    );

    // Selection carries the whole row, not just an index: the refreshed list
    // below is built from a *freshly fetched* item, so an index looked up
    // against the stale list would resolve to the wrong stream — or to none at
    // all, which is why a just-downloaded subtitle used to remember nothing.
    // The version goes with it for the same reason: its streams give the index
    // its meaning.
    const handleSubtitleChangeRef = useRef<
      | ((
          row: TrackMenuRow,
          source: MediaSourceInfo | null | undefined,
        ) => void)
      | null
    >(null);

    // State to trigger refresh of local subtitles list
    const [localSubtitlesRefreshKey, setLocalSubtitlesRefreshKey] = useState(0);

    /**
     * Client-side downloads that still exist on disk (the cache may be
     * cleared). The player resolves a sidecar row from the same list.
     */
    const localSubFiles = useMemo(
      () => (item?.Id ? savedSubtitleFiles(item.Id) : []),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [item?.Id, localSubtitlesRefreshKey],
    );

    const audioRows = useMemo(
      () =>
        buildAudioMenu(selectedOptions?.mediaSource?.MediaStreams, {
          selectedIndex: selectedOptions?.audioIndex,
          isTranscoding: Boolean(selectedOptions?.mediaSource?.TranscodingUrl),
          formatLabel: tvTrackLabel,
          originalLabel: t("common.original_audio"),
        }),
      [
        selectedOptions?.mediaSource,
        selectedOptions?.audioIndex,
        tvTrackLabel,
        t,
      ],
    );

    const subtitleRows = useMemo(
      () =>
        buildSubtitleMenu(selectedOptions?.mediaSource?.MediaStreams, {
          selectedIndex: selectedOptions?.subtitleIndex ?? SUBTITLES_OFF,
          offLabel: t("item_card.subtitles.none"),
          isTranscoding: Boolean(selectedOptions?.mediaSource?.TranscodingUrl),
          localSubs: localSubFiles,
          formatLabel: tvTrackLabel,
        }),
      [
        selectedOptions?.mediaSource,
        selectedOptions?.subtitleIndex,
        localSubFiles,
        tvTrackLabel,
        t,
      ],
    );

    /** The modal supplies its own "None", so the off row is dropped here. */
    const rowsToTracks = useCallback(
      (
        rows: TrackMenuRow[],
        source: MediaSourceInfo | null | undefined,
      ): Track[] =>
        rows
          .filter((row) => row.kind !== "off")
          .map((row) => ({
            name: row.label,
            index: row.index,
            isLocal: row.kind === "sidecar",
            localPath: row.localPath,
            setTrack: () => handleSubtitleChangeRef.current?.(row, source),
          })),
      [],
    );

    const subtitleTracksForModal = useMemo(
      () => rowsToTracks(subtitleRows, selectedOptions?.mediaSource),
      [subtitleRows, selectedOptions?.mediaSource, rowsToTracks],
    );

    // Get available media sources
    const mediaSources = useMemo(() => {
      return (itemWithSources ?? item)?.MediaSources ?? [];
    }, [item, itemWithSources]);

    // Audio options for selector
    const audioOptions: TVOptionItem<TrackMenuRow>[] = useMemo(
      () =>
        audioRows.map((row) => ({
          label: row.label,
          value: row,
          selected: row.selected,
        })),
      [audioRows],
    );

    // Media source options for selector
    const mediaSourceOptions: TVOptionItem<MediaSourceInfo>[] = useMemo(() => {
      return mediaSources.map((source) => {
        const videoStream = source.MediaStreams?.find(
          (s) => s.Type === "Video",
        );
        const displayName =
          videoStream?.DisplayTitle ||
          source.Name ||
          t("item_card.source_name", { name: source.Id });
        return {
          label: displayName,
          value: source,
          selected: source.Id === selectedOptions?.mediaSource?.Id,
        };
      });
    }, [mediaSources, selectedOptions?.mediaSource?.Id, t]);

    // Quality/bitrate options for selector
    const qualityOptions: TVOptionItem<Bitrate>[] = useMemo(
      () =>
        bitrateOptions(
          t,
          selectedOptions?.bitrate,
          selectedOptions?.mediaSource,
        ),
      [t, selectedOptions?.bitrate, selectedOptions?.mediaSource],
    );

    const rememberPick = useCallback(
      (
        kind: keyof TrackPicks,
        index: number,
        source: MediaSourceInfo | null | undefined,
      ) => {
        if (source) {
          picks.current = { ...picks.current, [kind]: { source, index } };
        }
      },
      [],
    );

    // Handlers for option changes. A pick here is as deliberate as one made
    // inside the player, so it feeds the per-series memory the same way —
    // otherwise the next episode comes back on the server's default track.
    const handleAudioChange = useCallback(
      (row: TrackMenuRow) => {
        rememberPick("audio", row.index, selectedOptions?.mediaSource);
        setSelectedOptions((prev) =>
          prev ? { ...prev, audioIndex: row.index } : undefined,
        );
        rememberSeriesTrackFromRow({
          item: itemWithSources ?? item,
          kind: "audio",
          row,
          settings,
        });
      },
      [
        item,
        itemWithSources,
        settings,
        rememberPick,
        selectedOptions?.mediaSource,
      ],
    );

    const handleSubtitleChange = useCallback(
      (row: TrackMenuRow, source: MediaSourceInfo | null | undefined) => {
        rememberPick("subtitle", row.index, source);
        setSelectedOptions((prev) =>
          prev
            ? {
                ...prev,
                subtitleIndex: row.index,
                subtitlePath:
                  row.kind === "sidecar" ? row.localPath : undefined,
              }
            : undefined,
        );
        rememberSeriesTrackFromRow({
          item: itemWithSources ?? item,
          kind: "subtitle",
          row,
          settings,
        });
      },
      [item, itemWithSources, settings, rememberPick],
    );

    // Keep the ref updated with the latest callback
    handleSubtitleChangeRef.current = handleSubtitleChange;

    const handleMediaSourceChange = useCallback(
      (mediaSource: MediaSourceInfo) => {
        if (!item) return;
        const picked = picks.current;
        setSelectedOptions((prev) =>
          prev
            ? onVersion(prev, item, mediaSource, settings, picked)
            : undefined,
        );
      },
      [item, settings],
    );

    const handleQualityChange = useCallback((bitrate: Bitrate) => {
      setSelectedOptions((prev) => (prev ? { ...prev, bitrate } : undefined));
    }, []);

    // Handle server-side subtitle download - invalidate queries to refresh tracks
    const handleServerSubtitleDownloaded = useCallback(() => {
      if (item?.Id) {
        queryClient.invalidateQueries({ queryKey: ["item", item.Id] });
      }
    }, [item?.Id, queryClient]);

    // Handle local subtitle download - trigger refresh of subtitle tracks
    const handleLocalSubtitleDownloaded = useCallback((_path: string) => {
      // Increment the refresh key to trigger re-computation of subtitleTracksForModal
      setLocalSubtitlesRefreshKey((prev) => prev + 1);
    }, []);

    // Refresh subtitle tracks by fetching fresh item data from Jellyfin
    const refreshSubtitleTracks = useCallback(async (): Promise<Track[]> => {
      if (!api || !item?.Id) return [];

      try {
        // Fetch fresh item data with media sources
        const response = await getLibraryApi(api).getItem({
          itemId: item.Id,
        });

        const freshItem = response.data;
        const mediaSourceId = selectedOptions?.mediaSource?.Id;

        // Find the matching media source
        const mediaSource = mediaSourceId
          ? freshItem.MediaSources?.find(
              (s: MediaSourceInfo) => s.Id === mediaSourceId,
            )
          : freshItem.MediaSources?.[0];

        // Same builder as the initial list — a second hand-rolled copy is how
        // the two drifted, and each row carries the language its own selection
        // will remember, so a track that exists only in this fresh fetch is
        // still stored correctly.
        return rowsToTracks(
          buildSubtitleMenu(mediaSource?.MediaStreams, {
            selectedIndex: selectedOptions?.subtitleIndex ?? SUBTITLES_OFF,
            offLabel: t("item_card.subtitles.none"),
            isTranscoding: Boolean(mediaSource?.TranscodingUrl),
            localSubs: localSubFiles,
            formatLabel: tvTrackLabel,
          }),
          mediaSource,
        );
      } catch (error) {
        console.error("Failed to refresh subtitle tracks:", error);
        return [];
      }
    }, [
      api,
      item?.Id,
      selectedOptions?.mediaSource?.Id,
      selectedOptions?.subtitleIndex,
      localSubFiles,
      rowsToTracks,
      tvTrackLabel,
      t,
    ]);

    // Get display values for buttons
    const selectedAudioLabel = useMemo(
      () =>
        audioRows.find((row) => row.selected)?.label ?? t("item_card.audio"),
      [audioRows, t],
    );

    const selectedSubtitleLabel = useMemo(
      () =>
        subtitleRows.find((row) => row.selected)?.label ??
        t("item_card.subtitles.label"),
      [subtitleRows, t],
    );

    const selectedMediaSourceLabel = useMemo(() => {
      const source = selectedOptions?.mediaSource;
      if (!source) return t("item_card.video");
      const videoStream = source.MediaStreams?.find((s) => s.Type === "Video");
      return videoStream?.DisplayTitle || source.Name || t("item_card.video");
    }, [selectedOptions?.mediaSource, t]);

    const selectedQualityLabel = useMemo(
      () =>
        selectedOptions?.bitrate
          ? bitrateLabel(t, selectedOptions.bitrate)
          : t("item_card.quality"),
      [selectedOptions?.bitrate, t],
    );

    // Format year and duration
    const year = item?.ProductionYear;
    const duration = runTimeTicks ? runtimeTicksToMinutes(runTimeTicks) : null;
    const hasProgress = (userData?.PlaybackPositionTicks ?? 0) > 0;
    const remainingTime = hasProgress
      ? runtimeTicksToMinutes(
          (runTimeTicks || 0) - (userData?.PlaybackPositionTicks || 0),
        )
      : null;

    // The cast cards, and whether the text line names the cast instead.
    const { cards: fullCast, castInText } = useTVCast(item);

    // Series/Season image URLs for episodes
    const seriesImageUrl = useMemo(
      () =>
        item?.Type === "Episode"
          ? getRelatedPosterUrl(api, item, "seriesPrimary", {
              width: sizes.posters.poster,
            })
          : null,
      [api, item, sizes.posters.poster],
    );

    const seasonImageUrl = useMemo(
      () =>
        item?.Type === "Episode"
          ? getRelatedPosterUrl(api, item, "seasonPrimary", {
              width: sizes.posters.poster,
            })
          : null,
      [api, item, sizes.posters.poster],
    );

    // Prefer the episode's still unless showSeriesPosterOnEpisode selects the
    // series-first landscape chain.
    const episodeImageUrl = useMemo(
      () =>
        item?.Type === "Episode"
          ? getItemImageUrl(
              api,
              item,
              settings.showSeriesPosterOnEpisode ? "wide" : "primary",
              { width: detailImageWidth, height: detailImageHeight },
            )
          : null,
      [
        api,
        item,
        settings.showSeriesPosterOnEpisode,
        detailImageWidth,
        detailImageHeight,
      ],
    );

    // Navigation handlers
    const handleActorPress = useCallback(
      (personId: string) => {
        // The id comes from the server: encoded, it stays one path segment
        // whatever it contains.
        router.push(`/(auth)/persons/${encodeURIComponent(personId)}`);
      },
      [router],
    );

    const handleSeriesPress = useCallback(() => {
      if (item?.SeriesId) {
        router.push(`/(auth)/series/${item.SeriesId}`);
      }
    }, [router, item?.SeriesId]);

    const handleSeasonPress = useCallback(() => {
      if (item?.SeriesId && item?.ParentIndexNumber) {
        router.push(
          `/(auth)/series/${item.SeriesId}?seasonIndex=${item.ParentIndexNumber}`,
        );
      }
    }, [router, item?.SeriesId, item?.ParentIndexNumber]);

    const handleEpisodePress = useCallback(
      (episode: BaseItemDto) => {
        const navigation = getItemNavigation(episode, "(home)");
        router.replace(navigation as any);
      },
      [router],
    );

    const handleCollectionPress = useCallback(
      (collection: BaseItemDto) => {
        if (!collection.Id) return;
        router.push(getItemNavigation(collection, "(home)") as any);
      },
      [router],
    );

    if (!item || !selectedOptions) return null;

    const playable = isPlayableItem(item);

    return (
      <View
        style={{
          flex: 1,
          backgroundColor: Colors.black,
        }}
      >
        {/* Full-screen backdrop */}
        <TVBackdrop item={item} />

        {/* Main content area */}
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            paddingTop: insets.top + scaleSize(140),
            paddingBottom: insets.bottom + scaleSize(60),
            paddingHorizontal: insets.left + scaleSize(80),
          }}
          showsVerticalScrollIndicator={false}
        >
          {/* Top section - Logo/Title + Metadata */}
          <View
            style={{
              flexDirection: "row",
              minHeight: windowHeight * TV_DETAIL_HEADER_MIN_HEIGHT_RATIO,
            }}
          >
            {/* Left side - Content */}
            <View style={{ flex: 1, justifyContent: "center" }}>
              {/* Logo or Title */}
              {logoUrl ? (
                <Image
                  source={{ uri: logoUrl }}
                  style={{
                    height: scaleSize(150),
                    width: "80%",
                    marginBottom: scaleSize(24),
                  }}
                  contentFit='contain'
                  contentPosition='left'
                />
              ) : (
                <Text
                  style={{
                    fontSize: typography.display,
                    fontWeight: "bold",
                    color: Colors.foreground,
                    marginBottom: scaleSize(20),
                  }}
                  numberOfLines={2}
                >
                  {item.Name}
                </Text>
              )}

              {/* Episode info for TV shows */}
              {item.Type === "Episode" && (
                <View style={{ marginBottom: scaleSize(16) }}>
                  <Text
                    style={{
                      fontSize: typography.title,
                      color: Colors.foreground,
                      fontWeight: "600",
                    }}
                  >
                    {item.SeriesName}
                  </Text>
                  <Text
                    style={{
                      fontSize: typography.body,
                      color: Colors.foreground,
                      marginTop: scaleSize(6),
                    }}
                  >
                    {[episodeCode(item, " "), item.Name]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </View>
              )}

              {/* Metadata badges row */}
              <TVMetadataBadges
                year={year}
                duration={duration}
                officialRating={item.OfficialRating}
                communityRating={item.CommunityRating}
                trailing={<AwardsBadge item={item} />}
              />

              {/* Genres */}
              {item.Genres && item.Genres.length > 0 && (
                <View style={{ marginBottom: scaleSize(24) }}>
                  <GenreTags genres={item.Genres} />
                </View>
              )}

              <OverviewText
                text={item.Overview}
                style={{ marginBottom: scaleSize(24) }}
              />

              {/* A Season, a Book or a folder can land on this page but has
                  no stream: say so rather than offer a Play button and
                  playback options that cannot work. */}
              {!playable && (
                <Text
                  style={{
                    fontSize: typography.callout,
                    color: Colors.foreground,
                    marginBottom: scaleSize(20),
                  }}
                >
                  {t("player.unsupported_item_type")}
                </Text>
              )}

              {/* Action buttons */}
              <View
                style={{
                  flexDirection: "row",
                  gap: scaleSize(16),
                  marginBottom: scaleSize(20),
                }}
              >
                {playable && (
                  <TVButton
                    testID='tv-play-button'
                    onPress={handlePlay}
                    hasTVPreferredFocus
                    variant='primary'
                  >
                    <Ionicons
                      name='play'
                      size={scaleSize(28)}
                      color={Colors.black}
                      style={{ marginRight: scaleSize(10) }}
                    />
                    <Text
                      style={{
                        fontSize: typography.callout,
                        fontWeight: "bold",
                        color: Colors.black,
                      }}
                    >
                      {hasProgress
                        ? t("home.sessions.time_left", { time: remainingTime })
                        : t("common.play")}
                    </Text>
                    {/* In a group this button plays for everyone in it. */}
                    {inSyncPlayGroup && !isOffline && (
                      <Ionicons
                        name='people'
                        size={scaleSize(26)}
                        color={Colors.black}
                        style={{ marginLeft: scaleSize(10) }}
                      />
                    )}
                  </TVButton>
                )}
                {/* Exactly one element asks for the initial focus: Play when
                    it is there, otherwise the first button left in the row. */}
                <TVFavoriteButton item={item} hasTVPreferredFocus={!playable} />
                <TVPlayedButton
                  item={versionItem ?? item}
                  disabled={isVersionPending}
                />
                <TVRefreshButton itemId={item.Id} />
                {!isOffline && item.Type !== "Program" && (
                  <TVSyncPlayButton items={[item]} title={item.Name} />
                )}
              </View>

              {/* Playback options */}
              {playable && (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    flexWrap: "wrap",
                    rowGap: scaleSize(12),
                    gap: scaleSize(12),
                    marginBottom: scaleSize(20),
                  }}
                >
                  {/* Quality selector */}
                  <TVOptionButton
                    label={t("item_card.quality")}
                    value={selectedQualityLabel}
                    maxWidth={scaleSize(200)}
                    onPress={() =>
                      showOptions({
                        title: t("item_card.quality"),
                        options: qualityOptions,
                        onSelect: handleQualityChange,
                      })
                    }
                  />

                  {/* Media source selector (only if multiple sources) */}
                  {mediaSources.length > 1 && (
                    <TVOptionButton
                      label={t("item_card.video")}
                      value={selectedMediaSourceLabel}
                      maxWidth={scaleSize(280)}
                      onPress={() =>
                        showOptions({
                          title: t("item_card.video"),
                          options: mediaSourceOptions,
                          onSelect: handleMediaSourceChange,
                        })
                      }
                    />
                  )}

                  {/* Audio selector */}
                  {audioRows.length > 0 && (
                    <TVOptionButton
                      label={t("item_card.audio")}
                      value={selectedAudioLabel}
                      maxWidth={scaleSize(280)}
                      onPress={() =>
                        showOptions({
                          title: t("item_card.audio"),
                          options: audioOptions,
                          onSelect: handleAudioChange,
                        })
                      }
                    />
                  )}

                  {/* Subtitle selector */}
                  {(subtitleRows.some((row) => row.kind === "server") ||
                    selectedOptions?.subtitleIndex !== undefined) && (
                    <TVOptionButton
                      label={t("item_card.subtitles.label")}
                      value={selectedSubtitleLabel}
                      maxWidth={scaleSize(280)}
                      onPress={() =>
                        showSubtitleModal({
                          item,
                          mediaSourceId: selectedOptions?.mediaSource?.Id,
                          subtitleTracks: subtitleTracksForModal,
                          currentSubtitleIndex:
                            selectedOptions?.subtitleIndex ?? -1,
                          // The modal owns its own "None" row, so hand the
                          // builder's off row back rather than a bare -1.
                          onDisableSubtitles: () => {
                            const offRow = subtitleRows.find(
                              (row) => row.kind === "off",
                            );
                            if (offRow)
                              handleSubtitleChange(
                                offRow,
                                selectedOptions?.mediaSource,
                              );
                          },
                          onServerSubtitleDownloaded:
                            handleServerSubtitleDownloaded,
                          onLocalSubtitleDownloaded:
                            handleLocalSubtitleDownloaded,
                          refreshSubtitleTracks,
                        })
                      }
                    />
                  )}
                </View>
              )}

              {/* Progress bar (if partially watched) */}
              {hasProgress && !!runTimeTicks && (
                <TVProgressBar
                  progress={
                    (userData?.PlaybackPositionTicks || 0) / runTimeTicks
                  }
                  fillColor={Colors.white}
                />
              )}
            </View>

            {/* Right side - Poster */}
            <View
              style={{
                width: detailImageWidth,
                marginLeft: scaleSize(50),
              }}
            >
              <View
                style={{
                  aspectRatio: item.Type === "Episode" ? 16 / 9 : 2 / 3,
                  borderRadius: scaleSize(16),
                  overflow: "hidden",
                  shadowColor: Colors.black,
                  shadowOffset: { width: 0, height: 10 },
                  shadowOpacity: 0.5,
                  shadowRadius: 20,
                }}
              >
                {item.Type === "Episode" ? (
                  episodeImageUrl ? (
                    <Image
                      source={{ uri: episodeImageUrl }}
                      style={{ width: "100%", height: "100%" }}
                      contentFit='cover'
                    />
                  ) : (
                    <View
                      style={{
                        width: "100%",
                        height: "100%",
                        backgroundColor: Colors.white10,
                      }}
                    />
                  )
                ) : (
                  <ItemImage
                    kind='primary'
                    item={item}
                    width={detailImageWidth}
                    height={detailImageHeight}
                    style={{
                      width: "100%",
                      height: "100%",
                    }}
                  />
                )}
              </View>
            </View>
          </View>

          {/* Additional info section */}
          <View style={{ marginTop: scaleSize(40) }}>
            {/* Season Episodes - Episode only */}
            {item.Type === "Episode" && seasonEpisodes.length > 1 && (
              <View style={{ marginBottom: scaleSize(40) }}>
                <Text
                  style={{
                    fontSize: typography.heading,
                    fontWeight: "600",
                    color: Colors.foreground,
                    marginBottom: scaleSize(24),
                  }}
                >
                  {t("item_card.more_from_this_season")}
                </Text>

                <TVEpisodeList
                  episodes={seasonEpisodes}
                  currentEpisodeId={item.Id}
                  onEpisodePress={handleEpisodePress}
                  onEpisodeLongPress={showItemActions}
                  firstEpisodeRefSetter={setFirstEpisodeRef}
                  horizontalPadding={insets.left + scaleSize(80)}
                />
              </View>
            )}

            {/* From this Series - Episode only */}
            <TVSeriesNavigation
              item={item}
              seriesImageUrl={seriesImageUrl}
              seasonImageUrl={seasonImageUrl}
              onSeriesPress={handleSeriesPress}
              onSeasonPress={handleSeasonPress}
            />

            {/* Visual Cast Section - Movies/Series/Episodes with circular actor cards */}
            {fullCast.length > 0 && (
              <TVCastSection
                cast={fullCast}
                onActorPress={handleActorPress}
                firstActorRefSetter={setFirstActorCardRef}
                horizontalPadding={insets.left + scaleSize(80)}
              />
            )}

            {/* Collections the item belongs to (Jellyfin 12 and newer).
                Gated here as well as in the query: a disabled query still
                hands back what it cached while online. */}
            {!isOffline && (
              <TVCollectionsSection
                collections={collections}
                onCollectionPress={handleCollectionPress}
                horizontalPadding={insets.left + scaleSize(80)}
              />
            )}

            {/* Cast & Crew (credits lines - directors, writers, etc.) */}
            <TVCastCrewText
              people={item.People}
              onPersonPress={isOffline ? undefined : handleActorPress}
              showCast={castInText}
            />

            {/* Technical details */}
            {selectedOptions.mediaSource?.MediaStreams &&
              selectedOptions.mediaSource.MediaStreams.length > 0 && (
                <TVTechnicalDetails
                  mediaStreams={selectedOptions.mediaSource.MediaStreams}
                />
              )}

            {/* Similar items - last, as on the phone. Only a movie or a
                series has any, and the row draws nothing otherwise. */}
            {!isOffline && (
              <TVSimilarItems
                item={item}
                horizontalPadding={insets.left + scaleSize(80)}
              />
            )}
          </View>
        </ScrollView>
      </View>
    );
  },
);

// Alias for the explicit require() in ItemContent.tsx / items/page.tsx —
// Metro does NOT auto-resolve .tv.tsx suffixes in this project.
export const ItemContent = ItemContentTV;
