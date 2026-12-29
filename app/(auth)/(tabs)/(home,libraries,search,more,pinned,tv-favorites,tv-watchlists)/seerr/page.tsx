import { Ionicons } from "@expo/vector-icons";
import type { BottomSheetModalMethods } from "@gorhom/bottom-sheet/lib/typescript/types";
import { useQuery } from "@tanstack/react-query";
import {
  useIsFocused,
  useLocalSearchParams,
  useNavigation,
  useSegments,
} from "expo-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, TouchableOpacity, View } from "react-native";
import { toast } from "sonner-native";
import { Button } from "@/components/Button";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { GenreTags } from "@/components/GenreTags";
import { OverviewText } from "@/components/OverviewText";
import { ParallaxScrollView } from "@/components/ParallaxPage";
import { SeerrRatings } from "@/components/Ratings";
import { AwaitTitleButton } from "@/components/seerr/AwaitTitleButton";
import Cast from "@/components/seerr/Cast";
import DetailFacts from "@/components/seerr/DetailFacts";
import ReportIssueModal from "@/components/seerr/ReportIssueModal";
import RequestModal from "@/components/seerr/RequestModal";
import { SeerrDetailsError } from "@/components/seerr/SeerrDetailsError";
import { SeerrRequestIcon } from "@/components/seerr/SeerrRequestIcon";
import { TVSeerrPage } from "@/components/seerr/tv";
import SeerrSeasons from "@/components/series/SeerrSeasons";
import { ItemActions } from "@/components/series/SeriesActions";
import { SeerrIssueColors } from "@/constants/Colors";
import { SEERR_BACKDROP_SIZE } from "@/constants/Seerr";
import {
  BACKGROUND_IMAGE_TRANSITION,
  POSTER_ASPECT_RATIO,
} from "@/constants/Values";
import useRouter from "@/hooks/useAppRouter";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSeerr } from "@/hooks/useSeerr";
import { useSeerrAutoRequest } from "@/hooks/useSeerrAutoRequest";
import { useSeerrIssueOffer } from "@/hooks/useSeerrIssueOffer";
import { useSeerrRequestOffer } from "@/hooks/useSeerrRequestOffer";
import { isAbortLikeError } from "@/utils/errors";
import { ANIME_KEYWORD_ID } from "@/utils/seerr/data";
import { seerrTabGroupOrHome } from "@/utils/seerr/navigation";
import { hasPermission, Permission } from "@/utils/seerr/permissions";
import { seerrDetailKey } from "@/utils/seerr/queries";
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

// Mobile page component
const MobilePage: React.FC = () => {
  useDismissKeyboardOnLeave();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams();
  const { t } = useTranslation();
  const router = useRouter();

  const {
    mediaTitle: titleParam,
    releaseYear: yearParam,
    posterSrc,
    mediaType,
    autoRequest,
    ...result
  } = params as unknown as SeerrDetailRouteParams;

  const navigation = useNavigation();
  const segments = useSegments();
  const from = seerrTabGroupOrHome(segments as string[]);
  const {
    seerrApi,
    seerrUser,
    requestMedia,
    refreshAfterRequest,
    getTitle,
    getYear,
  } = useSeerr();

  const [requestBody, _setRequestBody] = useState<MediaRequestBody>();
  const advancedReqModalRef = useRef<BottomSheetModalMethods>(null);
  const reportModalRef = useRef<BottomSheetModalMethods>(null);

  const {
    data: details,
    isError,
    isFetching,
    isFetchedAfterMount,
    isLoading,
    refetch,
  } = useQuery({
    enabled: !!seerrApi && !!result && !!result.id,
    queryKey: seerrDetailKey(
      seerrApi?.axios?.defaults?.baseURL,
      mediaType,
      result.id,
    ),
    staleTime: 0,
    refetchOnMount: true,
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
    retryOnMount: true,
    refetchInterval: 0,
    queryFn: async () => {
      return mediaType === MediaType.MOVIE
        ? seerrApi?.movieDetails(result.id!)
        : seerrApi?.tvDetails(result.id!);
    },
  });

  // Read from the details rather than isError: a query whose connection went
  // between two tries waits for it and has not failed. Cached details stay on
  // the page when a refetch fails.
  const detailsUnavailable = !!seerrApi && !details && !isFetching;

  // Route params can be blank when the entry point never had them; the TV
  // page already prefers the fetched title and year for the same reason.
  const mediaTitle = getTitle(details) || titleParam;
  const releaseYear = getYear(details) || yearParam;

  // Request, or Seerr's Request more on a series it knows with seasons left.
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

  const handleApproveRequest = useCallback(async () => {
    if (!pendingRequest?.id) return;

    try {
      await seerrApi?.approveRequest(pendingRequest.id);
      toast.success(t("seerr.toasts.request_approved"));
      refetch();
      refreshAfterRequest();
    } catch (error) {
      // Cut by a sign-out: whoever asked has left.
      if (isAbortLikeError(error)) return;
      toast.error(t("seerr.toasts.failed_to_approve_request"));
      console.error("Failed to approve request:", error);
    }
  }, [seerrApi, pendingRequest, refetch, refreshAfterRequest, t]);

  const handleDeclineRequest = useCallback(async () => {
    if (!pendingRequest?.id) return;

    try {
      await seerrApi?.declineRequest(pendingRequest.id);
      toast.success(t("seerr.toasts.request_declined"));
      refetch();
      refreshAfterRequest();
    } catch (error) {
      // Cut by a sign-out: whoever asked has left.
      if (isAbortLikeError(error)) return;
      toast.error(t("seerr.toasts.failed_to_decline_request"));
      console.error("Failed to decline request:", error);
    }
  }, [seerrApi, pendingRequest, refetch, refreshAfterRequest, t]);

  const { canReport, seasons: reportSeasons } = useSeerrIssueOffer(details);

  const setRequestBody = useCallback(
    (body: MediaRequestBody) => {
      _setRequestBody(body);
      advancedReqModalRef?.current?.present?.();
    },
    [_setRequestBody, advancedReqModalRef],
  );

  const request = useCallback(async () => {
    const body: MediaRequestBody = {
      mediaId: Number(result.id!),
      mediaType: mediaType!,
      // TMDB sends null for a show it has no TVDB id for, and the request
      // schema takes a number or nothing.
      tvdbId: details?.externalIds?.tvdbId ?? undefined,
      // A series opens Seerr's season table with nothing chosen yet.
      ...(mediaType === MediaType.TV && { seasons: [] }),
    };

    if (hasAdvancedRequestPermission || mediaType === MediaType.TV) {
      setRequestBody(body);
      return;
    }

    requestMedia(mediaTitle, body, refetch);
  }, [
    details,
    result,
    requestMedia,
    hasAdvancedRequestPermission,
    mediaTitle,
    refetch,
    mediaType,
    setRequestBody,
  ]);

  // Covered by components/seerr/SeerrPage.test.tsx and
  // hooks/useSeerrAutoRequest.test.tsx.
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
    onOpen: request,
  });

  const isAnime = useMemo(
    () =>
      (details?.keywords.some((k) => k.id === ANIME_KEYWORD_ID) || false) &&
      mediaType === MediaType.TV,
    [details],
  );

  useEffect(() => {
    if (details) {
      navigation.setOptions({
        headerRight: () => <ItemActions item={details} />,
      });
    }
  }, [details]);

  // Set once the library has the title. Read here rather than in the press
  // handler below, which would lose the check the button was drawn behind.
  const jellyfinMediaId = details?.mediaInfo?.jellyfinMediaId;
  const backdropPath = result.backdropPath || details?.backdropPath;

  return (
    <View
      className='flex-1 relative'
      style={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <ParallaxScrollView
        className='flex-1 opacity-100'
        headerHeight={300}
        headerImage={
          <View>
            {backdropPath ? (
              <Image
                cachePolicy={"memory-disk"}
                transition={BACKGROUND_IMAGE_TRANSITION}
                style={{
                  width: "100%",
                  height: "100%",
                }}
                source={{
                  uri: seerrApi?.imageProxy(backdropPath, SEERR_BACKDROP_SIZE),
                }}
              />
            ) : (
              <View
                style={{
                  width: "100%",
                  height: "100%",
                }}
                className='flex flex-col items-center justify-center border border-neutral-800 bg-neutral-900'
              >
                <Ionicons
                  name='image-outline'
                  size={24}
                  color='white'
                  style={{ opacity: 0.4 }}
                />
              </View>
            )}
          </View>
        }
      >
        <View className='flex flex-col'>
          {/* Gaps as styles here: a release build drops the space-x and
              space-y classes. */}
          <View style={{ gap: 16 }}>
            <View className='px-4'>
              <View className='flex flex-row justify-between w-full'>
                <View className='flex flex-col w-56'>
                  <SeerrRatings
                    result={
                      details ??
                      ({ ...result, mediaType } as
                        | MovieResult
                        | TvResult
                        | MovieDetails
                        | TvDetails)
                    }
                  />
                  <Text selectable className='font-bold text-2xl mb-1'>
                    {mediaTitle}
                  </Text>
                  <Text className='opacity-50'>{releaseYear}</Text>
                </View>
                <Image
                  className='absolute bottom-1 right-1 rounded-lg w-28 border-2 border-neutral-800/50 drop-shadow-2xl'
                  // As a style: a release build drops the aspect-[10/15] class
                  // from an image, and the poster came out as a thin bar.
                  style={{ aspectRatio: POSTER_ASPECT_RATIO }}
                  cachePolicy={"memory-disk"}
                  transition={BACKGROUND_IMAGE_TRANSITION}
                  source={{
                    uri:
                      posterSrc ||
                      seerrApi?.imageProxy(details?.posterPath, "w342"),
                  }}
                />
              </View>
              <View>
                <GenreTags
                  genres={details?.genres?.flatMap((g) => g.name ?? []) ?? []}
                />
              </View>
              {isLoading || isFetching ? (
                <Button
                  loading={true}
                  disabled={true}
                  color='purple'
                  className='mt-4'
                />
              ) : detailsUnavailable ? (
                <SeerrDetailsError onRetry={refetch} />
              ) : (
                (jellyfinMediaId || offersRequest || canReport) && (
                  // As on Seerr's page: play, then request, then the issue
                  // report as a button of its own icon.
                  <View className='flex flex-row mt-4' style={{ gap: 8 }}>
                    {jellyfinMediaId && (
                      <Button
                        className='flex-1 bg-purple-600/50 border-purple-400 ring-purple-400 text-white'
                        onPress={() => {
                          router.push({
                            pathname:
                              mediaType === MediaType.MOVIE
                                ? `/(auth)/(tabs)/${from}/items/page`
                                : `/(auth)/(tabs)/${from}/series/[id]`,
                            params: { id: jellyfinMediaId },
                          });
                        }}
                        iconLeft={
                          <Ionicons
                            name='play-outline'
                            size={20}
                            color='white'
                          />
                        }
                        style={{
                          borderWidth: 1,
                          borderStyle: "solid",
                        }}
                      >
                        <Text className='text-sm'>{t("common.play")}</Text>
                      </Button>
                    )}
                    {offersRequest && (
                      <Button
                        color='purple'
                        className='flex-1'
                        onPress={request}
                        iconLeft={<SeerrRequestIcon />}
                      >
                        {/* Play's size, beside it. */}
                        <Text className='text-sm'>
                          {requestMore
                            ? t("seerr.request_more")
                            : t("seerr.request_button")}
                        </Text>
                      </Button>
                    )}
                    {canReport && (
                      <TouchableOpacity
                        accessibilityRole='button'
                        accessibilityLabel={t("seerr.report_issue_button")}
                        onPress={() => reportModalRef.current?.present()}
                        style={{
                          aspectRatio: 1,
                          alignSelf: "stretch",
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: SeerrIssueColors.border,
                          backgroundColor: SeerrIssueColors.background,
                        }}
                      >
                        <Ionicons
                          name='warning-outline'
                          size={20}
                          color='white'
                        />
                      </TouchableOpacity>
                    )}
                  </View>
                )
              )}
              {/* Kept mounted while the details refetch, as after a request: remounted, it
                  would read the person's choices and titles again. */}
              {!isLoading && (
                <AwaitTitleButton
                  details={details}
                  mediaType={mediaType}
                  seerrUserId={seerrUser?.id}
                  className={jellyfinMediaId || offersRequest ? "mt-2" : "mt-4"}
                />
              )}
              {canManageRequests && pendingRequest && (
                <View className='flex flex-col mt-4' style={{ gap: 8 }}>
                  <View
                    className='flex flex-row items-center'
                    style={{ gap: 8 }}
                  >
                    <Ionicons name='person-outline' size={16} color='#9CA3AF' />
                    <Text className='text-sm text-neutral-400'>
                      {t("seerr.requested_by", {
                        user:
                          pendingRequest.requestedBy?.displayName ||
                          pendingRequest.requestedBy?.username ||
                          pendingRequest.requestedBy?.jellyfinUsername ||
                          t("seerr.unknown_user"),
                      })}
                    </Text>
                  </View>
                  <View className='flex flex-row' style={{ gap: 8 }}>
                    <Button
                      className='flex-1 bg-green-600/50 border-green-400 ring-green-400 text-green-100'
                      color='transparent'
                      onPress={handleApproveRequest}
                      iconLeft={
                        <Ionicons
                          name='checkmark-outline'
                          size={20}
                          color='white'
                        />
                      }
                      style={{
                        borderWidth: 1,
                        borderStyle: "solid",
                      }}
                    >
                      <Text className='text-sm'>{t("seerr.approve")}</Text>
                    </Button>
                    <Button
                      className='flex-1 bg-red-600/50 border-red-400 ring-red-400 text-red-100'
                      color='transparent'
                      onPress={handleDeclineRequest}
                      iconLeft={
                        <Ionicons
                          name='close-outline'
                          size={20}
                          color='white'
                        />
                      }
                      style={{
                        borderWidth: 1,
                        borderStyle: "solid",
                      }}
                    >
                      <Text className='text-sm'>{t("seerr.decline")}</Text>
                    </Button>
                  </View>
                </View>
              )}
              <OverviewText
                text={details?.overview || result.overview}
                className='mt-4'
              />
            </View>

            {mediaType === MediaType.TV && (
              <SeerrSeasons
                // Only before the first answer: a refetch keeps the list, and
                // with it the open seasons and the scroll position.
                isLoading={isLoading}
                details={details as TvDetails}
                refetch={refetch}
                hasAdvancedRequest={hasAdvancedRequestPermission}
                offersRequest={offersRequest}
                onAdvancedRequest={(data) => setRequestBody(data)}
              />
            )}
            <DetailFacts
              // The rows give the vertical rhythm, the box only the sides.
              className='px-3 border border-neutral-800 bg-neutral-900 rounded-xl'
              details={details}
            />
            <Cast details={details} />
          </View>
        </View>
      </ParallaxScrollView>
      <RequestModal
        ref={advancedReqModalRef}
        requestBody={requestBody}
        title={mediaTitle}
        id={result.id!}
        type={mediaType}
        isAnime={isAnime}
        details={
          mediaType === MediaType.TV ? (details as TvDetails) : undefined
        }
        advanced={hasAdvancedRequestPermission}
        onRequested={() => {
          _setRequestBody(undefined);
          advancedReqModalRef?.current?.close();
          refetch();
        }}
        onDismiss={() => _setRequestBody(undefined)}
      />
      {canReport && details?.mediaInfo?.id !== undefined && mediaType && (
        <ReportIssueModal
          ref={reportModalRef}
          mediaId={details.mediaInfo.id}
          mediaType={mediaType}
          title={mediaTitle}
          seasons={reportSeasons}
        />
      )}
    </View>
  );
};

// Platform-conditional page component
const Page: React.FC = () => {
  if (Platform.isTV) {
    return <TVSeerrPage />;
  }
  return <MobilePage />;
};

export default Page;
