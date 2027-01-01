import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import { useIsFocused, useLocalSearchParams, useSegments } from "expo-router";
import { useAtomValue } from "jotai";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  Platform,
  Pressable,
  ScrollView,
  TVFocusGuideView,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { toast } from "sonner-native";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { GenreTags } from "@/components/GenreTags";
import { Loader } from "@/components/Loader";
import { OverviewText } from "@/components/OverviewText";
import { SeerrRatings } from "@/components/Ratings";
import { SeerrRequestIcon } from "@/components/seerr/SeerrRequestIcon";
import { TVSeerrSeasons } from "@/components/seerr/tv/TVSeerrSeasons";
import { TVButton } from "@/components/tv";
import { useTVFocusAnimation } from "@/components/tv/hooks/useTVFocusAnimation";
import { SEERR_BACKDROP_SIZE, SEERR_BLOCKED_OPACITY } from "@/constants/Seerr";
import {
  TV_DETAIL_HEADER_MIN_HEIGHT_RATIO,
  TV_DETAIL_POSTER_WIDTH_RATIO,
} from "@/constants/TVDetailLayout";
import { getTVDetailSidePadding, getTVDetailTop } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { BACKGROUND_IMAGE_TRANSITION } from "@/constants/Values";
import useRouter from "@/hooks/useAppRouter";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSeerr } from "@/hooks/useSeerr";
import { useSeerrAutoRequest } from "@/hooks/useSeerrAutoRequest";
import { useSeerrRequestOffer } from "@/hooks/useSeerrRequestOffer";
import { useTVHeldUnderSheet } from "@/hooks/useTVHeldUnderSheet";
import { useTVIssueModal } from "@/hooks/useTVIssueModal";
import { useTVRequestModal } from "@/hooks/useTVRequestModal";
import { useTVSeasonSelectModal } from "@/hooks/useTVSeasonSelectModal";
import { tvIssueModalAtom } from "@/utils/atoms/tvIssueModal";
import { tvRequestModalAtom } from "@/utils/atoms/tvRequestModal";
import { tvSeasonSelectModalAtom } from "@/utils/atoms/tvSeasonSelectModal";
import { isAbortLikeError } from "@/utils/errors";
import { isAnimeSeries } from "@/utils/seerr/media";
import { seerrTabGroupOrHome } from "@/utils/seerr/navigation";
import { hasPermission, Permission } from "@/utils/seerr/permissions";
import type { SeerrDetailRouteParams } from "@/utils/seerr/seriesRequest";
import type {
  MediaRequest,
  MediaRequestBody,
  MovieDetails,
  MovieResult,
  TvDetails,
  TvResult,
} from "@/utils/seerr/types";
import { MediaRequestStatus, MediaType } from "@/utils/seerr/types";

// Cast card component
interface TVCastCardProps {
  person: {
    id: number;
    name: string;
    character?: string;
    profilePath?: string | null;
  };
  imageProxy: (path: string, size?: string) => string;
  onPress: () => void;
  refSetter?: (ref: ViewInstance | null) => void;
}

const TVCastCard: React.FC<TVCastCardProps> = ({
  person,
  imageProxy,
  onPress,
  refSetter,
}) => {
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.08 });

  const profileUrl = person.profilePath
    ? imageProxy(person.profilePath, "w185")
    : null;

  return (
    <Pressable
      ref={refSetter}
      onPress={onPress}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            width: 140,
            alignItems: "center",
            shadowColor: "#fff",
            shadowOffset: { width: 0, height: 0 },
            shadowOpacity: focused ? 0.4 : 0,
            shadowRadius: focused ? 12 : 0,
          },
        ]}
      >
        <View
          style={{
            width: 120,
            height: 120,
            borderRadius: 60,
            overflow: "hidden",
            backgroundColor: "rgba(255,255,255,0.1)",
            marginBottom: 12,
            borderWidth: focused ? 3 : 0,
            borderColor: "#fff",
          }}
        >
          {profileUrl ? (
            <Image
              source={{ uri: profileUrl }}
              style={{ width: "100%", height: "100%" }}
              contentFit='cover'
              cachePolicy='memory-disk'
            />
          ) : (
            <View
              style={{
                flex: 1,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <Ionicons name='person' size={48} color='rgba(255,255,255,0.4)' />
            </View>
          )}
        </View>
        <Text
          style={{
            fontSize: typography.callout,
            color: focused ? "#fff" : "rgba(255,255,255,0.9)",
            fontWeight: "600",
            textAlign: "center",
          }}
          numberOfLines={2}
        >
          {person.name}
        </Text>
        {person.character && (
          <Text
            style={{
              fontSize: typography.callout,
              color: focused
                ? "rgba(255,255,255,0.7)"
                : "rgba(255,255,255,0.5)",
              textAlign: "center",
              marginTop: 4,
            }}
            numberOfLines={1}
          >
            {person.character}
          </Text>
        )}
      </Animated.View>
    </Pressable>
  );
};

export const TVSeerrPage: React.FC = () => {
  const typography = useScaledTVTypography();
  const insets = useSafeAreaInsets();
  const sidePadding = getTVDetailSidePadding(insets.left);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const params = useLocalSearchParams();
  const { t } = useTranslation();
  const router = useRouter();
  const segments = useSegments();
  const from = seerrTabGroupOrHome(segments as string[]);

  const {
    mediaTitle: titleParam,
    releaseYear: yearParam,
    posterSrc,
    mediaType,
    autoRequest,
    ...result
  } = params as unknown as SeerrDetailRouteParams;

  const {
    seerrApi,
    seerrUser,
    requestMedia,
    refreshAfterRequest,
    getTitle,
    getYear,
  } = useSeerr();
  const { showRequestModal } = useTVRequestModal();
  const { showSeasonSelectModal } = useTVSeasonSelectModal();
  const { showIssueModal } = useTVIssueModal();

  // Refs for TVFocusGuideView destinations (useState triggers re-render when set)
  const [playButtonRef, setPlayButtonRef] = useState<ViewInstance | null>(null);
  const [firstCastCardRef, setFirstCastCardRef] = useState<ViewInstance | null>(
    null,
  );
  const [firstSeasonCardRef, setFirstSeasonCardRef] =
    useState<ViewInstance | null>(null);

  const {
    data: latestDetails,
    isError,
    isFetching,
    isFetchedAfterMount,
    isLoading,
    refetch,
  } = useQuery({
    enabled: !!seerrApi && !!result && !!result.id,
    queryKey: ["seerr", "detail", mediaType, result.id],
    staleTime: 0,
    refetchOnMount: true,
    queryFn: async () => {
      return mediaType === MediaType.MOVIE
        ? seerrApi?.movieDetails(result.id!)
        : seerrApi?.tvDetails(result.id!);
    },
  });

  const seasonModalOpen = useAtomValue(tvSeasonSelectModalAtom) !== null;
  const requestModalOpen = useAtomValue(tvRequestModalAtom) !== null;
  const issueModalOpen = useAtomValue(tvIssueModalAtom) !== null;
  const modalOpen = seasonModalOpen || requestModalOpen || issueModalOpen;

  // A request changes the page, its Request button first, and must not while
  // tvOS closes the sheet: see useTVHeldUnderSheet.
  const {
    shown: details,
    onFocus: handlePageFocus,
    onBlur: handlePageBlur,
  } = useTVHeldUnderSheet(latestDetails, modalOpen);

  // Read from the details rather than isError: a query whose connection went
  // between two tries waits for it and has not failed. Cached details stay on
  // the page when a refetch fails.
  const detailsUnavailable = !!seerrApi && !details && !isFetching;

  // The title and year come with the route from search, not from Discover's
  // rows: Seerr's details give them either way.
  const mediaTitle = getTitle(details) || titleParam;
  const releaseYear = getYear(details) || yearParam;

  // Request, or Seerr's Request more, by the phone's own rule.
  const {
    hasAdvancedRequestPermission,
    requestMore,
    offersRequest,
    isSettingsLoading,
  } = useSeerrRequestOffer(details, mediaType);

  const canManageRequests = useMemo(() => {
    if (!seerrUser) return false;
    return hasPermission(Permission.MANAGE_REQUESTS, seerrUser.permissions);
  }, [seerrUser]);

  const pendingRequest = useMemo(() => {
    return details?.mediaInfo?.requests?.find(
      (r: MediaRequest) => r.status === MediaRequestStatus.PENDING,
    );
  }, [details]);

  // Get cast
  const cast = useMemo(() => {
    return details?.credits?.cast?.slice(0, 10) ?? [];
  }, [details]);

  // Backdrop URL
  const backdropUrl = useMemo(() => {
    const path = details?.backdropPath || result.backdropPath;
    return path ? seerrApi?.imageProxy(path, SEERR_BACKDROP_SIZE) : null;
  }, [details, result.backdropPath, seerrApi]);

  // Poster URL
  const posterUrl = useMemo(() => {
    if (posterSrc) return posterSrc;
    const path = details?.posterPath;
    return path ? seerrApi?.imageProxy(path, "w342") : null;
  }, [posterSrc, details, seerrApi]);

  // Handlers
  // None acts while the details reload: the buttons stay up for the focus,
  // but still tell of what was there before. Dimmed rather than disabled, which
  // would send the focus away.
  const heldBack = isFetching ? { opacity: SEERR_BLOCKED_OPACITY } : undefined;
  const handleApproveRequest = useCallback(async () => {
    if (!pendingRequest?.id || isFetching) return;
    try {
      await seerrApi?.approveRequest(pendingRequest.id);
      toast.success(t("seerr.toasts.request_approved"));
      refetch();
      refreshAfterRequest();
    } catch (error) {
      // Cut by a sign-out: whoever asked has left.
      if (isAbortLikeError(error)) return;
      toast.error(t("seerr.toasts.failed_to_approve_request"));
    }
  }, [seerrApi, pendingRequest, isFetching, refetch, refreshAfterRequest, t]);

  const handleDeclineRequest = useCallback(async () => {
    if (!pendingRequest?.id || isFetching) return;
    try {
      await seerrApi?.declineRequest(pendingRequest.id);
      toast.success(t("seerr.toasts.request_declined"));
      refetch();
      refreshAfterRequest();
    } catch (error) {
      // Cut by a sign-out: whoever asked has left.
      if (isAbortLikeError(error)) return;
      toast.error(t("seerr.toasts.failed_to_decline_request"));
    }
  }, [seerrApi, pendingRequest, isFetching, refetch, refreshAfterRequest, t]);

  const handleRequest = useCallback(async () => {
    if (isFetching) return;
    const body: MediaRequestBody = {
      mediaId: Number(result.id!),
      mediaType: mediaType!,
      tvdbId: details?.externalIds?.tvdbId ?? undefined,
      ...(mediaType === MediaType.TV && {
        seasons: (details as TvDetails)?.seasons
          ?.filter?.((s) => s.seasonNumber !== 0)
          ?.map?.((s) => s.seasonNumber),
      }),
    };

    if (hasAdvancedRequestPermission) {
      showRequestModal({
        requestBody: body,
        title: mediaTitle,
        id: result.id!,
        mediaType: mediaType!,
        isAnime: isAnimeSeries(details),
        onRequested: refetch,
      });
      return;
    }

    requestMedia(mediaTitle, body, refetch);
  }, [
    details,
    isFetching,
    result,
    requestMedia,
    hasAdvancedRequestPermission,
    mediaTitle,
    refetch,
    mediaType,
    showRequestModal,
  ]);

  const handleOpenSeasonSelectModal = useCallback(() => {
    if (!details || isFetching) return;
    showSeasonSelectModal({
      series: details as TvDetails,
      title: mediaTitle,
      mediaId: Number(result.id!),
      tvdbId: details?.externalIds?.tvdbId ?? undefined,
      hasAdvancedRequestPermission,
      onRequested: refetch,
    });
  }, [
    mediaTitle,
    result,
    details,
    isFetching,
    hasAdvancedRequestPermission,
    refetch,
    showSeasonSelectModal,
  ]);

  // A season's own request, as the phone's "+" beside it (SeerrSeasons).
  const handleRequestSeason = useCallback(
    (seasonNumber: number) => {
      if (isFetching) return;
      const body: MediaRequestBody = {
        mediaId: Number(result.id!),
        mediaType: MediaType.TV,
        tvdbId: details?.externalIds?.tvdbId ?? undefined,
        seasons: [seasonNumber],
      };
      if (hasAdvancedRequestPermission) {
        showRequestModal({
          requestBody: body,
          title: mediaTitle,
          id: result.id!,
          mediaType: MediaType.TV,
          isAnime: isAnimeSeries(details),
          onRequested: refetch,
        });
        return;
      }
      requestMedia(
        `${mediaTitle}, ${
          seasonNumber === 0
            ? t("seerr.specials")
            : t("seerr.season_number", { season_number: seasonNumber })
        }`,
        body,
        refetch,
      );
    },
    [
      result,
      details,
      isFetching,
      hasAdvancedRequestPermission,
      showRequestModal,
      mediaTitle,
      refetch,
      requestMedia,
      t,
    ],
  );

  const isFocused = useIsFocused();
  useSeerrAutoRequest({
    enabled: autoRequest === "true" && mediaType === MediaType.TV,
    isFocused,
    isFetchedAfterMount,
    // offersRequest reads the specials off until the public settings answer.
    isFetching: isFetching || isSettingsLoading,
    isError,
    offersRequest,
    refetch,
    onOpen: handleOpenSeasonSelectModal,
  });

  // Android TV restores focus to nothing when a modal route closes. The row
  // remounts once the modal is gone — hasTVPreferredFocus is only reliably
  // honored at mount, so a remount pulls the focus where a requestTVFocus on
  // an existing view is refused. The atom is the open→closed signal, but a
  // modal's close() nulls it before router.back(), while its focus trap is
  // still mounted — so the remount also waits for the screen's focus, which
  // only lands once the pop has finished.
  const modalWasOpenRef = useRef(false);
  const [focusEpoch, setFocusEpoch] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    if (modalOpen) {
      modalWasOpenRef.current = true;
      return;
    }
    if (!modalWasOpenRef.current || !isFocused) return;
    // Not before the idle task runs: a blur in between cancels it, and the
    // focus that comes back must schedule one again.
    const task = requestIdleCallback(() => {
      modalWasOpenRef.current = false;
      setFocusEpoch((epoch) => epoch + 1);
    });
    return () => cancelIdleCallback(task);
  }, [isFocused, modalOpen]);

  const handlePlay = useCallback(() => {
    const jellyfinMediaId = details?.mediaInfo?.jellyfinMediaId;
    if (!jellyfinMediaId) return;
    router.push({
      pathname:
        mediaType === MediaType.MOVIE
          ? `/(auth)/(tabs)/${from}/items/page`
          : `/(auth)/(tabs)/${from}/series/[id]`,
      params: { id: jellyfinMediaId },
    });
  }, [details, mediaType, router, from]);

  const handleCastPress = useCallback(
    (personId: number) => {
      router.push(`/(auth)/(tabs)/${from}/seerr/person/${personId}` as any);
    },
    [router, from],
  );

  const hasJellyfinMedia = !!details?.mediaInfo?.jellyfinMediaId;
  const requestedByName =
    pendingRequest?.requestedBy?.displayName ||
    pendingRequest?.requestedBy?.username ||
    pendingRequest?.requestedBy?.jellyfinUsername ||
    t("seerr.unknown_user");

  // On Apple TV only until the first answer: a reload keeps the page up, for the
  // same reason (useTVHeldUnderSheet). On Android TV the row takes the focus as
  // it mounts, and a reload can take the focused button away: it still remounts.
  const keepsPage = Platform.OS === "ios" && isFetchedAfterMount;
  if (isLoading || (isFetching && !keepsPage)) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: "#000",
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <Loader />
      </View>
    );
  }

  return (
    <View
      style={{ flex: 1, backgroundColor: "#000" }}
      onFocus={handlePageFocus}
      onBlur={handlePageBlur}
    >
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
        {backdropUrl ? (
          <Image
            source={{ uri: backdropUrl }}
            style={{ width: "100%", height: "100%" }}
            contentFit='cover'
            cachePolicy='memory-disk'
            transition={BACKGROUND_IMAGE_TRANSITION}
          />
        ) : (
          <View style={{ flex: 1, backgroundColor: "#1a1a1a" }} />
        )}
        {/* Bottom gradient */}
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
        {/* Left gradient */}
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
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingTop: getTVDetailTop(insets.top, windowWidth, windowHeight),
          paddingBottom: insets.bottom + 60,
          paddingHorizontal: sidePadding,
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Top section - Poster + Content */}
        <View
          style={{
            flexDirection: "row",
            minHeight: windowHeight * TV_DETAIL_HEADER_MIN_HEIGHT_RATIO,
          }}
        >
          {/* Left side - Poster */}
          <View
            style={{
              width: windowWidth * TV_DETAIL_POSTER_WIDTH_RATIO,
              marginRight: 50,
            }}
          >
            <View
              style={{
                aspectRatio: 2 / 3,
                borderRadius: 16,
                overflow: "hidden",
                shadowColor: "#000",
                shadowOffset: { width: 0, height: 10 },
                shadowOpacity: 0.5,
                shadowRadius: 20,
              }}
            >
              {posterUrl ? (
                <Image
                  source={{ uri: posterUrl }}
                  style={{ width: "100%", height: "100%" }}
                  contentFit='cover'
                  cachePolicy='memory-disk'
                />
              ) : (
                <View
                  style={{
                    flex: 1,
                    backgroundColor: "rgba(255,255,255,0.1)",
                    justifyContent: "center",
                    alignItems: "center",
                  }}
                >
                  <Ionicons
                    name='image-outline'
                    size={48}
                    color='rgba(255,255,255,0.3)'
                  />
                </View>
              )}
            </View>
          </View>

          {/* Right side - Content */}
          <View style={{ flex: 1 }}>
            {/* Ratings */}
            {details && (
              <SeerrRatings
                result={
                  details as MovieDetails | TvDetails | MovieResult | TvResult
                }
              />
            )}

            {/* Title */}
            <Text
              style={{
                fontSize: typography.display,
                fontWeight: "bold",
                color: "#FFFFFF",
                marginTop: 8,
                marginBottom: 12,
              }}
              numberOfLines={2}
            >
              {mediaTitle}
            </Text>

            {/* Year */}
            <Text
              style={{
                fontSize: typography.body,
                color: "rgba(255,255,255,0.7)",
                marginBottom: 16,
              }}
            >
              {releaseYear}
            </Text>

            {/* Genres */}
            {details?.genres && details.genres.length > 0 && (
              <View style={{ marginBottom: 24 }}>
                <GenreTags
                  genres={details.genres.flatMap((g) => g.name ?? [])}
                />
              </View>
            )}

            {/* Not part of the modal recovery effect above: the overview
                opener stays mounted and takes its focus back itself
                (useTVModalOpener), so closing the dialog never strands it. */}
            <OverviewText
              text={details?.overview || result.overview}
              style={{ marginBottom: 32 }}
            />

            {/* In place of the action row, which has nothing to offer without
                the details, and gives the page something to focus. */}
            {detailsUnavailable && (
              <View
                style={{ alignItems: "flex-start", gap: 16, marginBottom: 24 }}
              >
                <Text style={{ fontSize: typography.body, color: "#9CA3AF" }}>
                  {t("seerr.details_unavailable")}
                </Text>
                <TVButton
                  variant='secondary'
                  onPress={() => void refetch()}
                  hasTVPreferredFocus
                >
                  <Text
                    style={{
                      fontSize: typography.callout,
                      fontWeight: "bold",
                      color: "#FFFFFF",
                    }}
                  >
                    {t("home.retry")}
                  </Text>
                </TVButton>
              </View>
            )}

            {/* Action buttons. Keyed by focusEpoch so a closed modal can
                remount the row and let preferred focus land natively. */}
            <View
              key={focusEpoch}
              style={{
                flexDirection: "row",
                gap: 16,
                marginBottom: 24,
              }}
            >
              {hasJellyfinMedia && (
                <TVButton
                  onPress={handlePlay}
                  hasTVPreferredFocus
                  variant='primary'
                  refSetter={setPlayButtonRef}
                >
                  <Ionicons
                    name='play'
                    size={28}
                    color='#000000'
                    style={{ marginRight: 10 }}
                  />
                  <Text
                    style={{
                      fontSize: typography.callout,
                      fontWeight: "bold",
                      color: "#000000",
                    }}
                  >
                    {t("common.play")}
                  </Text>
                </TVButton>
              )}

              {/* Seerr's one request button (RequestButton), as on the phone:
                  a series picks its seasons in the season sheet. */}
              {offersRequest && (
                <TVButton
                  onPress={
                    mediaType === MediaType.TV
                      ? handleOpenSeasonSelectModal
                      : handleRequest
                  }
                  variant='secondary'
                  hasTVPreferredFocus={!hasJellyfinMedia}
                  refSetter={!hasJellyfinMedia ? setPlayButtonRef : undefined}
                  scaleAmount={1.01}
                  style={heldBack}
                >
                  <View style={{ marginRight: 8 }}>
                    <SeerrRequestIcon size={24} color='#FFFFFF' />
                  </View>
                  <Text
                    style={{
                      fontSize: typography.callout,
                      fontWeight: "bold",
                      color: "#FFFFFF",
                    }}
                  >
                    {requestMore
                      ? t("seerr.request_more")
                      : t("seerr.request_button")}
                  </Text>
                </TVButton>
              )}

              {/* Report an issue in Seerr's yellow, as on the phone, shaped
                  like the buttons beside it. */}
              {hasJellyfinMedia && details?.mediaInfo?.id !== undefined && (
                <TVButton
                  variant='warning'
                  onPress={() =>
                    showIssueModal({
                      title: mediaTitle,
                      mediaId: details.mediaInfo!.id,
                    })
                  }
                >
                  <Ionicons
                    name='warning-outline'
                    size={24}
                    color='#FFFFFF'
                    style={{ marginRight: 8 }}
                  />
                  <Text
                    style={{
                      fontSize: typography.callout,
                      fontWeight: "bold",
                      color: "#FFFFFF",
                    }}
                  >
                    {t("seerr.report_issue_button")}
                  </Text>
                </TVButton>
              )}
            </View>

            {/* Approve/Decline for managers */}
            {canManageRequests && pendingRequest && (
              <View style={{ marginBottom: 24 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    marginBottom: 12,
                  }}
                >
                  <Ionicons name='person-outline' size={18} color='#9CA3AF' />
                  <Text
                    style={{
                      fontSize: typography.callout,
                      color: "#9CA3AF",
                      marginLeft: 8,
                    }}
                  >
                    {t("seerr.requested_by", { user: requestedByName })}
                  </Text>
                </View>

                <View style={{ flexDirection: "row", gap: 16 }}>
                  <TVButton
                    onPress={handleApproveRequest}
                    variant='secondary'
                    style={heldBack}
                  >
                    <Ionicons
                      name='checkmark'
                      size={22}
                      color='#FFFFFF'
                      style={{ marginRight: 8 }}
                    />
                    <Text
                      style={{
                        fontSize: typography.callout,
                        fontWeight: "600",
                        color: "#FFFFFF",
                      }}
                    >
                      {t("seerr.approve")}
                    </Text>
                  </TVButton>

                  <TVButton
                    onPress={handleDeclineRequest}
                    variant='secondary'
                    style={heldBack}
                  >
                    <Ionicons
                      name='close'
                      size={22}
                      color='#FFFFFF'
                      style={{ marginRight: 8 }}
                    />
                    <Text
                      style={{
                        fontSize: typography.callout,
                        fontWeight: "600",
                        color: "#FFFFFF",
                      }}
                    >
                      {t("seerr.decline")}
                    </Text>
                  </TVButton>
                </View>
              </View>
            )}
          </View>
        </View>

        {/* Between the buttons and the seasons, stacked like the cast's: down
            from the buttons to the first season, up from the seasons to the
            buttons. The seasons start under the poster, left of the buttons,
            where tvOS looks for nothing going down. */}
        {mediaType === MediaType.TV && firstSeasonCardRef && (
          <TVFocusGuideView
            destinations={[firstSeasonCardRef]}
            style={{
              height: 1,
              width: windowWidth,
              marginLeft: -sidePadding,
            }}
          />
        )}
        {mediaType === MediaType.TV && firstSeasonCardRef && playButtonRef && (
          <TVFocusGuideView
            destinations={[playButtonRef]}
            style={{
              height: 1,
              width: windowWidth,
              marginLeft: -sidePadding,
            }}
          />
        )}

        {/* Seasons, as the phone lists them */}
        {mediaType === MediaType.TV && details && (
          <TVSeerrSeasons
            details={details as TvDetails}
            offersRequest={offersRequest}
            reloading={isFetching}
            onRequestSeason={handleRequestSeason}
            firstCardRef={setFirstSeasonCardRef}
          />
        )}

        {/* Cast section */}
        {cast.length > 0 && seerrApi && (
          <View style={{ marginTop: 24 }}>
            <Text
              style={{
                fontSize: typography.heading,
                fontWeight: "bold",
                color: "#FFFFFF",
                marginBottom: 16,
              }}
            >
              {t("seerr.cast")}
            </Text>

            {/* Focus guides for bidirectional navigation - stacked together */}
            {/* Downward: action buttons → first cast card. A series' seasons
                sit in between, and the focus walks through them on its own:
                a guide here would hold it on the cast going back up. */}
            {!firstSeasonCardRef && firstCastCardRef && (
              <TVFocusGuideView
                destinations={[firstCastCardRef]}
                style={{
                  height: 1,
                  width: windowWidth,
                  marginLeft: -sidePadding,
                }}
              />
            )}
            {/* Upward: cast → action buttons. A series' seasons sit in
                between, so there the focus goes up to them on its own. */}
            {!firstSeasonCardRef && playButtonRef && (
              <TVFocusGuideView
                destinations={[playButtonRef]}
                style={{
                  height: 1,
                  width: windowWidth,
                  marginLeft: -sidePadding,
                }}
              />
            )}

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ overflow: "visible" }}
              contentContainerStyle={{
                paddingVertical: 16,
                gap: 28,
              }}
            >
              {cast.map((person, index) => (
                <TVCastCard
                  key={person.id}
                  person={person}
                  imageProxy={(path, size) =>
                    seerrApi.imageProxy(path, size || "w185")
                  }
                  onPress={() => handleCastPress(person.id)}
                  refSetter={index === 0 ? setFirstCastCardRef : undefined}
                />
              ))}
            </ScrollView>
          </View>
        )}
      </ScrollView>
    </View>
  );
};
