import { Ionicons } from "@expo/vector-icons";
import type {
  BaseItemDto,
  BaseItemKind,
} from "@jellyfin/sdk/lib/generated-client/models";
import { ItemFilter } from "@jellyfin/sdk/lib/generated-client/models";
import {
  getLibraryApi,
  getShowApi,
  getSuggestionApi,
  getUserViewApi,
} from "@jellyfin/sdk/lib/utils/api";
import {
  hashKey,
  type QueryFunction,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Animated,
  AppState,
  Platform,
  View,
} from "react-native";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";
import { InfiniteScrollingCollectionList } from "@/components/home/InfiniteScrollingCollectionList.tv";
import { StreamystatsPromotedWatchlists } from "@/components/home/StreamystatsPromotedWatchlists.tv";
import { StreamystatsRecommendations } from "@/components/home/StreamystatsRecommendations.tv";
import {
  TVHeroCarousel,
  TVHeroCarouselSkeleton,
} from "@/components/home/TVHeroCarousel";
import {
  TVHomeBackdrop,
  type TVHomeBackdropRef,
} from "@/components/home/TVHomeBackdrop";
import {
  isLargeTVHome,
  TV_HOME_SECTION_GAP,
} from "@/components/home/tvHeroLayout";
import { useHomeInitialFocus } from "@/components/home/useHomeInitialFocus";
import { Loader } from "@/components/Loader";
import { TVGridRetry } from "@/components/tv/TVGridRetry";
import { TV_CONTENT_REFRESH_MS } from "@/constants/Query";
import { getTVContentTop } from "@/constants/TVSizes";
import {
  tvTypographyScaleAtom,
  useScaledTVTypography,
} from "@/constants/TVTypography";
import { UPCOMING_HOME_PAGE_SIZE } from "@/constants/Upcoming";
import useRouter from "@/hooks/useAppRouter";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useRefreshLibraryOnFocus } from "@/hooks/useRefreshLibraryOnFocus";
import { useRemapHiddenLibraries } from "@/hooks/useRemapHiddenLibraries";
import { useInvalidatePlaybackProgressCache } from "@/hooks/useRevalidatePlaybackProgressCache";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import {
  useRequestFailedMessage,
  useServerUnreachableMessage,
} from "@/hooks/useServerUnreachableMessage";
import { useTVContentPolling } from "@/hooks/useTVContentPolling";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import {
  apiAtom,
  cacheVersionAtom,
  userAtom,
} from "@/providers/JellyfinProvider";
import { type HomeSection, useSettings } from "@/utils/atoms/settings";
import {
  fetchCustomHomeSection,
  firstSentParentId,
  homeSectionPageSize,
  servedHomeSections,
} from "@/utils/customHomeSection";
import { isJellyfinId } from "@/utils/jellyfin/itemId";
import { scaleSize } from "@/utils/scaleSize";
import { updateTVDiscovery } from "@/utils/tvDiscovery/sync";
import { fetchUpcomingEpisodes } from "@/utils/upcomingEpisodes";
import { isVideoSessionOpen } from "@/utils/videoSession";

const HORIZONTAL_PADDING = scaleSize(60);
// Generous gap between sections for Apple TV+ aesthetic
const SECTION_GAP = scaleSize(TV_HOME_SECTION_GAP);

type HeroQueryResult = {
  items: BaseItemDto[];
  hasResume: boolean;
  hasNextUp: boolean;
};

const normalizeHeroData = (
  data: HeroQueryResult | BaseItemDto[] | undefined,
): HeroQueryResult | undefined => {
  if (data === undefined) return undefined;
  if (Array.isArray(data)) {
    return { items: data, hasResume: true, hasNextUp: true };
  }
  return data;
};

type HeroSource = "resume" | "nextUp" | "both";

/**
 * Follows fetchCustomHomeSection's precedence (items → nextUp → latest →
 * upcoming → custom) so a section that resolves through an earlier source is never
 * hidden as a hero duplicate. Neither is a section of one library: the hero
 * takes from all of them, and may hold none of that one's.
 */
const heroDuplicateSource = (
  section: HomeSection,
): "resume" | "nextUp" | undefined => {
  if (section.items) {
    if (
      !section.items.filters?.includes(ItemFilter.IsResumable) ||
      isJellyfinId(section.items.parentId)
    ) {
      return undefined;
    }
    // Server plugin configs routinely omit includeItemTypes on their custom
    // Continue Watching section, so an omitted list counts as covered by the
    // hero while explicit non-Movie/Episode types (such as Video) stay visible.
    const includeItemTypes = section.items.includeItemTypes;
    if (
      !includeItemTypes?.length ||
      includeItemTypes.every((kind) => kind === "Movie" || kind === "Episode")
    ) {
      return "resume";
    }
    return undefined;
  }
  if (section.nextUp) {
    return section.nextUp.enableRewatching ||
      section.nextUp.enableResumable ||
      isJellyfinId(section.nextUp.parentId)
      ? undefined
      : "nextUp";
  }
  if (section.latest || section.upcoming) {
    return undefined;
  }
  if (section.custom && isJellyfinId(firstSentParentId(section.custom))) {
    return undefined;
  }
  const endpoint = section.custom?.endpoint?.toLowerCase();
  if (endpoint?.includes("/shows/nextup")) {
    const query = section.custom?.query;
    const queryEnables =
      query?.enableRewatching === true ||
      query?.enableRewatching === "true" ||
      query?.enableResumable === true ||
      query?.enableResumable === "true";
    const paramStart = endpoint.indexOf("?");
    const params =
      paramStart === -1
        ? null
        : new URLSearchParams(endpoint.slice(paramStart + 1));
    const urlEnables =
      params?.get("enablerewatching") === "true" ||
      params?.get("enableresumable") === "true";
    return queryEnables || urlEnables ? undefined : "nextUp";
  }
  if (endpoint?.includes("/useritems/resume")) {
    return "resume";
  }
  return undefined;
};

type InfiniteScrollingCollectionListSection = {
  type: "InfiniteScrollingCollectionList";
  heroSource?: HeroSource;
  title?: string;
  queryKey: (string | undefined | null)[];
  queryFn: QueryFunction<BaseItemDto[], any, number>;
  orientation?: "horizontal" | "vertical";
  pageSize?: number;
  parentId?: string;
  collectionType?: BaseItemDto["CollectionType"];
};

type Section = InfiniteScrollingCollectionListSection;

type HomeListItem =
  | { type: "hero"; key: "tv-hero" }
  | {
      type: "section";
      key: string;
      section: Section;
      index: number;
    }
  | { type: "streamystats"; key: "tv-streamystats" };

export const Home = () => {
  const queryClient = useQueryClient();
  const typography = useScaledTVTypography();
  // Android scrolls just enough to show the focused poster, which leaves the
  // name under it off the screen. The markers make it show the whole row. tvOS
  // does so by itself.
  const snapsToRows =
    isLargeTVHome(useAtomValue(tvTypographyScaleAtom)) &&
    Platform.OS === "android";
  const _router = useRouter();
  const { t } = useTranslation();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const cacheVersion = useAtomValue(cacheVersionAtom);
  // Only the first Home of a sign-in may pull the focus off the tab bar, and
  // only its first content: clearing the cache rebuilds the content under the
  // same Home (keyed on cacheVersion), and the new first card would ask again.
  const firstCacheVersion = useRef(cacheVersion);
  const takesInitialFocus =
    useHomeInitialFocus(api?.accessToken) &&
    cacheVersion === firstCacheVersion.current;
  const insets = useSafeAreaInsets();
  const { settings } = useSettings();
  const {
    isConnected,
    serverConnected,
    loading: retryLoading,
    retryCheck,
  } = useNetworkStatus();
  const unreachableMessage = useServerUnreachableMessage();
  const _invalidateCache = useInvalidatePlaybackProgressCache();
  const { showItemActions } = useTVItemActionModal();

  // Fallback refresh for newly added content when returning to the home screen
  // (primary path is the LibraryChanged WebSocket event).
  useRefreshLibraryOnFocus();

  const userViewsKey = ["home", "userViews", user?.Id];
  const userViewsPolling = useTVContentPolling(userViewsKey);
  const {
    data,
    error,
    errorUpdateCount,
    isLoading: l1,
    refetch: refetchViews,
  } = useQuery({
    queryKey: userViewsKey,
    queryFn: async () => {
      if (!api || !user?.Id) {
        return null;
      }

      const response = await getUserViewApi(api).getUserViews({
        userId: user.Id,
      });

      return response.data.Items || null;
    },
    enabled: !!api && !!user?.Id,
    staleTime: TV_CONTENT_REFRESH_MS,
    refetchInterval: userViewsPolling,
  });
  useRemapHiddenLibraries(data, user?.Id);
  // A refresh that fails keeps the libraries it had, and the home with them. With none
  // to keep, the error stays while they are asked for again: query-core goes back to
  // pending meanwhile, and the loader would unmount the Retry that has the focus.
  const e1 = data === undefined && errorUpdateCount > 0;
  const failedMessage = useRequestFailedMessage(error);

  // Fetch hero items (Continue Watching + Next Up combined)
  const heroKey = useMemo(() => ["home", "heroItems", user?.Id], [user?.Id]);
  const heroPolling = useTVContentPolling(heroKey);
  const { data: heroData, isLoading: heroLoading } = useQuery({
    queryKey: heroKey,
    queryFn: async (): Promise<HeroQueryResult> => {
      if (!api || !user?.Id) {
        return { items: [], hasResume: true, hasNextUp: true };
      }

      const [resumeResponse, nextUpResponse] = await Promise.all([
        getLibraryApi(api)
          .getResumeItems({
            userId: user.Id,
            enableImageTypes: ["Primary", "Backdrop", "Thumb"],
            includeItemTypes: ["Movie", "Episode"],
            fields: ["Overview"],
            startIndex: 0,
            limit: 10,
          })
          .catch(() => null),
        getShowApi(api)
          .getNextUp({
            userId: user.Id,
            startIndex: 0,
            limit: 10,
            fields: ["Overview"],
            enableImageTypes: ["Primary", "Backdrop", "Thumb"],
            enableResumable: false,
          })
          .catch(() => null),
      ]);

      const hasResume = resumeResponse !== null;
      const hasNextUp = nextUpResponse !== null;
      if (!hasResume && !hasNextUp) {
        throw new Error("Failed to load hero items");
      }

      const resumeItems = resumeResponse?.data.Items || [];
      const nextUpItems = nextUpResponse?.data.Items || [];

      // Combine, sort by recent activity, and dedupe
      const combined = [...resumeItems, ...nextUpItems];
      const sorted = combined.sort((a, b) => {
        const dateA = a.UserData?.LastPlayedDate || a.DateCreated || "";
        const dateB = b.UserData?.LastPlayedDate || b.DateCreated || "";
        return new Date(dateB).getTime() - new Date(dateA).getTime();
      });

      const seen = new Set<string>();
      const deduped: BaseItemDto[] = [];
      for (const item of sorted) {
        if (!item.Id || seen.has(item.Id)) continue;
        seen.add(item.Id);
        deduped.push(item);
      }

      const items = deduped.slice(0, 15);
      if (deduped.length === 0 && (!hasResume || !hasNextUp)) {
        throw new Error("Incomplete empty hero response");
      }

      return { items, hasResume, hasNextUp };
    },
    select: normalizeHeroData,
    enabled: !!api && !!user?.Id,
    staleTime: TV_CONTENT_REFRESH_MS,
    refetchInterval: heroPolling,
  });
  const heroItems = heroData?.items;

  // Leaving the app mid-film only pauses the player: nothing invalidates Home,
  // and its polling is stopped. The launcher the user lands on still shows what
  // the hero last answered.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "background" || !isVideoSessionOpen()) return;
      // A link into the app can stack a second Home with a listener of its own:
      // they share one request instead of each cancelling the last.
      void queryClient.refetchQueries(
        { queryKey: heroKey, exact: true, type: "active" },
        { cancelRefetch: false },
      );
    });
    return () => subscription.remove();
  }, [queryClient, heroKey]);

  useEffect(() => {
    if (!heroData) return;
    // The launcher replaces its published row with this list, so partial
    // results stay in-app only.
    if (!heroData.hasResume || !heroData.hasNextUp) return;
    updateTVDiscovery({
      api,
      sections: [
        {
          title: t("home.continue_and_next_up"),
          items: heroData.items,
        },
      ],
      useEpisodeImages: settings?.useEpisodeImagesForNextUp,
    });
  }, [api, heroData, t, settings?.useEpisodeImagesForNextUp]);

  const userViews = useMemo(
    () => data?.filter((l) => !settings?.hiddenLibraries?.includes(l.Id!)),
    [data, settings?.hiddenLibraries],
  );

  const collections = useMemo(() => {
    const allow = ["movies", "tvshows"];
    return (
      userViews?.filter(
        (c) => c.CollectionType && allow.includes(c.CollectionType),
      ) || []
    );
  }, [userViews]);

  const createCollectionConfig = useCallback(
    (
      title: string,
      queryKey: string[],
      includeItemTypes: BaseItemKind[],
      parentId: string | undefined,
      collectionType: BaseItemDto["CollectionType"],
      pageSize = 10,
    ): InfiniteScrollingCollectionListSection => ({
      title,
      queryKey,
      queryFn: async ({ pageParam = 0 }) => {
        if (!api) return [];
        const allData =
          (
            await getLibraryApi(api).getLatestMedia({
              userId: user?.Id,
              limit: 10,
              fields: ["PrimaryImageAspectRatio"],
              imageTypeLimit: 1,
              enableImageTypes: ["Primary", "Backdrop", "Thumb"],
              includeItemTypes,
              parentId,
            })
          ).data || [];

        return allData.slice(pageParam, pageParam + pageSize);
      },
      type: "InfiniteScrollingCollectionList",
      pageSize,
      parentId,
      collectionType,
    }),
    [api, user?.Id],
  );

  const defaultSections = useMemo(() => {
    if (!api || !user?.Id) return [];

    const latestMediaViews = collections.map((c) => {
      const includeItemTypes: BaseItemKind[] =
        c.CollectionType === "tvshows" || c.CollectionType === "movies"
          ? []
          : ["Movie"];
      const title = t("home.recently_added_in", { libraryName: c.Name });
      const queryKey: string[] = [
        "home",
        `recentlyAddedIn${c.CollectionType}`,
        user.Id!,
        c.Id!,
      ];
      return createCollectionConfig(
        title || "",
        queryKey,
        includeItemTypes,
        c.Id,
        c.CollectionType,
        10,
      );
    });

    const sortByRecentActivity = (items: BaseItemDto[]): BaseItemDto[] => {
      return items.sort((a, b) => {
        const dateA = a.UserData?.LastPlayedDate || a.DateCreated || "";
        const dateB = b.UserData?.LastPlayedDate || b.DateCreated || "";
        return new Date(dateB).getTime() - new Date(dateA).getTime();
      });
    };

    const deduplicateById = (items: BaseItemDto[]): BaseItemDto[] => {
      const seen = new Set<string>();
      return items.filter((item) => {
        if (!item.Id || seen.has(item.Id)) return false;
        seen.add(item.Id);
        return true;
      });
    };

    const firstSections: Section[] = settings.mergeNextUpAndContinueWatching
      ? [
          {
            title: t("home.continue_and_next_up"),
            queryKey: ["home", "continueAndNextUp"],
            queryFn: async ({ pageParam = 0 }) => {
              const [resumeResponse, nextUpResponse] = await Promise.all([
                getLibraryApi(api).getResumeItems({
                  userId: user.Id,
                  enableImageTypes: ["Primary", "Backdrop", "Thumb"],
                  includeItemTypes: ["Movie", "Episode"],
                  startIndex: 0,
                  limit: 20,
                }),
                getShowApi(api).getNextUp({
                  userId: user?.Id,
                  startIndex: 0,
                  limit: 20,
                  enableImageTypes: ["Primary", "Backdrop", "Thumb"],
                  enableResumable: false,
                }),
              ]);

              const resumeItems = resumeResponse.data.Items || [];
              const nextUpItems = nextUpResponse.data.Items || [];

              const combined = [...resumeItems, ...nextUpItems];
              const sorted = sortByRecentActivity(combined);
              const deduplicated = deduplicateById(sorted);

              return deduplicated.slice(pageParam, pageParam + 10);
            },
            type: "InfiniteScrollingCollectionList",
            heroSource: "both",
            orientation: "horizontal",
            pageSize: 10,
          },
        ]
      : [
          {
            title: t("home.continue_watching"),
            queryKey: ["home", "resumeItems"],
            queryFn: async ({ pageParam = 0 }) =>
              (
                await getLibraryApi(api).getResumeItems({
                  userId: user.Id,
                  enableImageTypes: ["Primary", "Backdrop", "Thumb"],
                  includeItemTypes: ["Movie", "Episode"],
                  startIndex: pageParam,
                  limit: 10,
                })
              ).data.Items || [],
            type: "InfiniteScrollingCollectionList",
            heroSource: "resume",
            orientation: "horizontal",
            pageSize: 10,
          },
          {
            title: t("home.next_up"),
            queryKey: ["home", "nextUp-all"],
            queryFn: async ({ pageParam = 0 }) =>
              (
                await getShowApi(api).getNextUp({
                  userId: user?.Id,
                  startIndex: pageParam,
                  limit: 10,
                  enableImageTypes: ["Primary", "Backdrop", "Thumb"],
                  enableResumable: false,
                })
              ).data.Items || [],
            type: "InfiniteScrollingCollectionList",
            heroSource: "nextUp",
            orientation: "horizontal",
            pageSize: 10,
          },
        ];

    // After Continue watching and Next up: the hero stands in for those two,
    // and source-aware filtering drops only the rows its answers cover.
    const upcomingSections: Section[] = settings.showUpcomingOnHome
      ? [
          {
            title: t("upcoming.title"),
            queryKey: ["home", "upcoming", user.Id],
            queryFn: ({ pageParam = 0 }) =>
              fetchUpcomingEpisodes(api, {
                userId: user.Id!,
                startIndex: pageParam,
                limit: UPCOMING_HOME_PAGE_SIZE,
              }),
            type: "InfiniteScrollingCollectionList",
            orientation: "horizontal",
            pageSize: UPCOMING_HOME_PAGE_SIZE,
          },
        ]
      : [];

    const ss: Section[] = [
      ...firstSections,
      ...upcomingSections,
      ...latestMediaViews,
      ...(!settings?.streamyStatsMovieRecommendations
        ? [
            {
              title: t("home.suggested_movies"),
              queryKey: ["home", "suggestedMovies", user?.Id],
              queryFn: async ({ pageParam = 0 }: { pageParam?: number }) =>
                (
                  await getSuggestionApi(api).getSuggestions({
                    userId: user?.Id,
                    startIndex: pageParam,
                    limit: 10,
                    mediaType: ["Video"],
                    type: ["Movie"],
                  })
                ).data.Items || [],
              type: "InfiniteScrollingCollectionList" as const,
              orientation: "vertical" as const,
              pageSize: 10,
            },
          ]
        : []),
    ];
    return ss;
  }, [
    api,
    user?.Id,
    collections,
    t,
    createCollectionConfig,
    settings?.streamyStatsMovieRecommendations,
    settings.mergeNextUpAndContinueWatching,
    settings.showUpcomingOnHome,
  ]);

  const customSections = useMemo(() => {
    if (!api || !user?.Id || !settings?.home?.sections) return [];
    const ss: Section[] = [];
    servedHomeSections(
      settings.home.sections,
      settings.showUpcomingOnHome,
    ).forEach((section, index) => {
      const id = section.title || `section-${index}`;
      const pageSize = homeSectionPageSize(section);
      ss.push({
        title: t(`${id}`),
        queryKey: ["home", "custom", String(index), section.title ?? null],
        queryFn: ({ pageParam = 0 }) =>
          fetchCustomHomeSection(api, {
            section,
            index,
            userId: user?.Id,
            pageParam,
            pageSize,
          }),
        type: "InfiniteScrollingCollectionList",
        heroSource: heroDuplicateSource(section),
        orientation: section?.orientation || "vertical",
        pageSize,
      });
    });
    return ss;
  }, [api, user?.Id, settings?.home?.sections, settings.showUpcomingOnHome, t]);

  const hasCustomSections = Boolean(settings?.home?.sections);

  const showHero = Boolean(
    heroItems && heroItems.length > 0 && settings.showHeroCarousel,
  );
  const showHeroSkeleton = Boolean(
    !showHero && settings.showHeroCarousel && heroLoading,
  );
  const heroSlotActive = showHero || showHeroSkeleton;

  // One piece of content takes the initial focus: the hero when it has items,
  // the first row otherwise. It is settled once the hero has answered, so the
  // rows do not take it first and lose it to a hero that turns up later (its
  // refetch), which asked for it again even with the user on the tab bar. If
  // the user focused a row card while the hero was still loading, neither the
  // hero nor the first row may steal focus afterward.
  const userFocusedDuringHeroWaitRef = useRef(false);
  const initialFocusOwner = useRef<"hero" | "rows" | "none" | null>(null);
  const canSettleInitialFocus =
    Boolean(isConnected) &&
    serverConnected === true &&
    !e1 &&
    !l1 &&
    Boolean(api && user?.Id);
  if (
    initialFocusOwner.current === null &&
    canSettleInitialFocus &&
    (!settings.showHeroCarousel || !heroLoading)
  ) {
    if (userFocusedDuringHeroWaitRef.current) {
      initialFocusOwner.current = "none";
    } else {
      initialFocusOwner.current = showHero ? "hero" : "rows";
    }
  }
  const heroTakesInitialFocus =
    takesInitialFocus && initialFocusOwner.current === "hero";
  const rowsTakeInitialFocus =
    takesInitialFocus && initialFocusOwner.current === "rows";

  // During hero load every duplicate row waits. Once populated, a row is
  // omitted only when the hero covers the source that row uses.
  const sections = hasCustomSections ? customSections : defaultSections;
  const renderedSections = useMemo(() => {
    const isSourceCovered = (source: HeroSource): boolean => {
      if (!heroSlotActive) return false;
      if (showHeroSkeleton) return true;
      if (!heroData) return false;
      if (source === "resume") return heroData.hasResume;
      if (source === "nextUp") return heroData.hasNextUp;
      return heroData.hasResume && heroData.hasNextUp;
    };
    return sections.filter(
      (s) => !s.heroSource || !isSourceCovered(s.heroSource),
    );
  }, [sections, heroSlotActive, showHeroSkeleton, heroData]);

  // The backdrop holds the focused item, so a focus move re-renders it and
  // nothing else here. With the hero slot active or the backdrop off, steady-
  // state row focus gets no handler and does no backdrop work. While waiting
  // for initial hero load, a temporary handler records user navigation so a
  // late hero does not steal focus.
  const isBackdropVisible = Boolean(
    !heroSlotActive && settings.showHomeBackdrop,
  );
  const backdropRef = useRef<TVHomeBackdropRef>(null);
  const handleItemFocus = useCallback((item: BaseItemDto) => {
    backdropRef.current?.handleItemFocus(item);
  }, []);
  const handlePendingRowFocus = useCallback(() => {
    userFocusedDuringHeroWaitRef.current = true;
  }, []);
  let onItemFocus: ((item: BaseItemDto) => void) | undefined;
  if (isBackdropVisible) {
    onItemFocus = handleItemFocus;
  } else if (
    initialFocusOwner.current === null &&
    takesInitialFocus &&
    showHeroSkeleton
  ) {
    onItemFocus = handlePendingRowFocus;
  }

  // Render Streamystats sections after Recently Added sections. For default
  // sections, place them before Suggested Movies when present; for custom
  // sections, place them at the end.
  const hasSuggestedMovies =
    !settings?.streamyStatsMovieRecommendations && !settings?.home?.sections;
  const hasStreamystatsContent = Boolean(
    settings.streamyStatsMovieRecommendations ||
      settings.streamyStatsSeriesRecommendations ||
      settings.streamyStatsPromotedWatchlists,
  );

  const listItems = useMemo<HomeListItem[]>(() => {
    const items: HomeListItem[] = [];
    if (heroSlotActive) {
      items.push({ type: "hero", key: "tv-hero" });
    }
    const sectionItems: HomeListItem[] = renderedSections.map(
      (section, index) => ({
        type: "section",
        key: hashKey(section.queryKey),
        section,
        index,
      }),
    );
    if (hasStreamystatsContent) {
      const streamystatsItem: HomeListItem = {
        type: "streamystats",
        key: "tv-streamystats",
      };
      if (hasSuggestedMovies) {
        const insertAt = Math.max(0, sectionItems.length - 1);
        sectionItems.splice(insertAt, 0, streamystatsItem);
      } else {
        sectionItems.push(streamystatsItem);
      }
    }
    items.push(...sectionItems);
    return items;
  }, [
    heroSlotActive,
    renderedSections,
    hasSuggestedMovies,
    hasStreamystatsContent,
  ]);

  const keyExtractor = useCallback((item: HomeListItem) => item.key, []);

  // Drives the hero's text on the native side, with no render as it scrolls.
  const scrollY = useRef(new Animated.Value(0)).current;
  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: true,
      }),
    [scrollY],
  );
  // A list that mounts again, after a lost connection say, is back at its top
  // and sends no scroll event for it. The same list keeps its place, though
  // Animated attaches this ref again as Home renders.
  const scrolledListRef = useRef<unknown>(null);
  const resetScroll = useCallback(
    (list: unknown) => {
      if (!list || list === scrolledListRef.current) return;
      scrolledListRef.current = list;
      scrollY.setValue(0);
    },
    [scrollY],
  );

  const renderListItem = useCallback(
    ({ item }: { item: HomeListItem }) => {
      if (item.type === "hero") {
        return (
          <View
            style={{ marginBottom: SECTION_GAP }}
            scrollSnapAlign={snapsToRows ? "start" : undefined}
          >
            {showHero && heroItems ? (
              <TVHeroCarousel
                items={heroItems}
                onItemLongPress={showItemActions}
                takesInitialFocus={heroTakesInitialFocus}
                scrollY={scrollY}
              />
            ) : showHeroSkeleton ? (
              <TVHeroCarouselSkeleton />
            ) : null}
          </View>
        );
      }

      if (item.type === "streamystats") {
        return (
          <View style={{ gap: SECTION_GAP, marginBottom: SECTION_GAP }}>
            {settings.streamyStatsMovieRecommendations && (
              <StreamystatsRecommendations
                title={t(
                  "home.settings.plugins.streamystats.recommended_movies",
                )}
                type='Movie'
                onItemFocus={onItemFocus}
              />
            )}
            {settings.streamyStatsSeriesRecommendations && (
              <StreamystatsRecommendations
                title={t(
                  "home.settings.plugins.streamystats.recommended_series",
                )}
                type='Series'
                onItemFocus={onItemFocus}
              />
            )}
            {settings.streamyStatsPromotedWatchlists && (
              <StreamystatsPromotedWatchlists onItemFocus={onItemFocus} />
            )}
          </View>
        );
      }

      // First section only gets preferred focus when hero slot is inactive
      const isFirstSection =
        rowsTakeInitialFocus && item.index === 0 && !heroSlotActive;

      return (
        <View
          testID={`tv-home-row-${item.index}`}
          style={{ marginBottom: SECTION_GAP }}
          scrollSnapAlign={snapsToRows ? "end" : undefined}
        >
          <InfiniteScrollingCollectionList
            title={item.section.title}
            queryKey={item.section.queryKey}
            queryFn={item.section.queryFn}
            orientation={item.section.orientation}
            displayShowName={true}
            hideIfEmpty
            pageSize={item.section.pageSize}
            isFirstSection={isFirstSection}
            onItemFocus={onItemFocus}
            parentId={item.section.parentId}
            collectionType={item.section.collectionType}
          />
        </View>
      );
    },
    [
      showHero,
      heroItems,
      showHeroSkeleton,
      showItemActions,
      heroTakesInitialFocus,
      scrollY,
      snapsToRows,
      rowsTakeInitialFocus,
      heroSlotActive,
      onItemFocus,
      settings.streamyStatsMovieRecommendations,
      settings.streamyStatsSeriesRecommendations,
      settings.streamyStatsPromotedWatchlists,
      t,
    ],
  );

  if (!isConnected || serverConnected !== true) {
    let title = "";
    let subtitle = "";

    if (!isConnected) {
      title = t("home.no_internet");
      subtitle = t("home.no_internet_message");
    } else if (serverConnected === null) {
      title = t("home.checking_server_connection");
      subtitle = t("home.checking_server_connection_message");
    } else if (!serverConnected) {
      title = t("home.server_unreachable");
      subtitle = unreachableMessage;
    }
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: HORIZONTAL_PADDING,
        }}
      >
        <Text
          style={{
            fontSize: typography.heading,
            fontWeight: "bold",
            marginBottom: 8,
            color: "#FFFFFF",
          }}
        >
          {title}
        </Text>
        <Text
          style={{
            textAlign: "center",
            opacity: 0.7,
            fontSize: typography.body,
            color: "#FFFFFF",
          }}
        >
          {subtitle}
        </Text>

        <View style={{ marginTop: 24 }}>
          <Button
            color='black'
            onPress={retryCheck}
            justify='center'
            className='px-4'
            iconRight={
              retryLoading ? null : (
                <Ionicons name='refresh' size={24} color='white' />
              )
            }
          >
            {retryLoading ? (
              <ActivityIndicator size='small' color='white' />
            ) : (
              t("home.retry")
            )}
          </Button>
        </View>
      </View>
    );
  }

  if (e1)
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: HORIZONTAL_PADDING,
        }}
      >
        <Text
          style={{
            fontSize: typography.heading,
            fontWeight: "bold",
            marginBottom: 8,
            color: "#FFFFFF",
          }}
        >
          {t("home.oops")}
        </Text>
        <Text
          style={{
            textAlign: "center",
            opacity: 0.7,
            fontSize: typography.body,
            color: "#FFFFFF",
          }}
        >
          {failedMessage}
        </Text>
        <View style={{ marginTop: 24 }}>
          <TVGridRetry onRetry={() => refetchViews()} retrying={l1} />
        </View>
      </View>
    );

  if (l1)
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
        <Loader />
      </View>
    );

  return (
    <View key={cacheVersion} style={{ flex: 1, backgroundColor: "#000000" }}>
      {/* Dynamic backdrop with crossfade - only shown when hero is disabled */}
      {isBackdropVisible && <TVHomeBackdrop ref={backdropRef} />}

      <Animated.FlatList
        testID='tv-home-list'
        ref={resetScroll}
        onScroll={onScroll}
        scrollEventThrottle={16}
        snapToAlignment={snapsToRows ? "item" : undefined}
        data={listItems}
        keyExtractor={keyExtractor}
        renderItem={renderListItem}
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
        removeClippedSubviews={false}
        initialNumToRender={heroSlotActive ? 3 : 4}
        maxToRenderPerBatch={2}
        windowSize={3}
        contentContainerStyle={{
          paddingTop: heroSlotActive
            ? 0
            : getTVContentTop(insets.top, scaleSize(100)),
          paddingBottom: insets.bottom + 60,
        }}
      />
    </View>
  );
};
