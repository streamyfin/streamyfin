import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { useNavigation } from "expo-router";
import { useAtom } from "jotai";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, View } from "react-native";
import { type Bitrate } from "@/components/BitrateSelector";
import { OutputButton } from "@/components/cast/OutputButton";
import type { BottomSheetModal } from "@/components/common/BottomSheetModal";
import {
  HeaderBacking,
  useHeaderBacking,
} from "@/components/common/HeaderBacking";
import { HeaderButtonGroup } from "@/components/common/HeaderButton";
import { ItemImage } from "@/components/common/ItemImage";
import { Text } from "@/components/common/Text";
import { DownloadPageItem } from "@/components/DownloadItem";
import { ItemCollections } from "@/components/ItemCollections";
import { ItemCredits } from "@/components/item/ItemCredits";
import { ItemMoreMenu } from "@/components/item/ItemMoreMenu";
import { ItemPeopleSections } from "@/components/item/ItemPeopleSections";
import { UnplayableNotice } from "@/components/item/UnplayableNotice";
import { MediaSourceButton } from "@/components/MediaSourceButton";
import { OverviewText } from "@/components/OverviewText";
import { ParallaxScrollView } from "@/components/ParallaxPage";
import { PlayButton } from "@/components/PlayButton";
import { PlayedStatus } from "@/components/PlayedStatus";
import { SimilarItems } from "@/components/SimilarItems";
import { CurrentSeries } from "@/components/series/CurrentSeries";
import { SeasonEpisodesCarousel } from "@/components/series/SeasonEpisodesCarousel";
import { SyncPlayQueueButton } from "@/components/syncplay/SyncPlayQueueButton";
import { Colors } from "@/constants/Colors";
import { LOGO_HEIGHT } from "@/constants/Images";
import { PLAY_ROW, TINTED_ROUND_BUTTON_COLOR } from "@/constants/TintedPage";
import { useCompleteItemHandoff } from "@/hooks/useCompleteItemHandoff";
import useDefaultPlaySettings from "@/hooks/useDefaultPlaySettings";
import { useHeaderHasButtons } from "@/hooks/useHeaderHasButtons";
import { useIsClockOnLight } from "@/hooks/useIsClockOnLight";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { usePictureTint } from "@/hooks/usePictureTint";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useTintedHeaderHeight } from "@/hooks/useTintedHeaderHeight";
import { useVersionItemState } from "@/hooks/useVersionItem";
import { useDownload } from "@/providers/DownloadProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { useSettings } from "@/utils/atoms/settings";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import {
  canPlayInRemoteSession,
  hasNoSource,
  isPlayableItem,
} from "@/utils/jellyfin/media/isPlayableItem";
import { AddToFavorites } from "./AddToFavorites";
import { ItemHeader } from "./ItemHeader";
import { ItemTechnicalDetailsSheet } from "./ItemTechnicalDetails";

const ItemContentTV = Platform.isTV
  ? require("./ItemContent.tv").ItemContentTV
  : null;

const OVERVIEW_LINES = 3;

export type SelectedOptions = {
  bitrate: Bitrate;
  mediaSource: MediaSourceInfo | undefined;
  audioIndex: number | undefined;
  subtitleIndex: number;
};

interface ItemContentProps {
  item?: BaseItemDto | null;
  itemWithSources?: BaseItemDto | null;
  /** The full item's request failed and there is none to show. */
  itemWithSourcesFailed?: boolean;
  isLoading?: boolean;
  /** The item is the season row's copy, shown until the page's own is loaded. */
  isItemProvisional?: boolean;
}

// Mobile-specific implementation
const ItemContentMobile: React.FC<ItemContentProps> = ({
  item,
  itemWithSources,
  itemWithSourcesFailed,
  isItemProvisional = false,
}) => {
  const [api] = useAtom(apiAtom);
  const isOffline = useOfflineMode();
  const { getDownloadedItemById } = useDownload();
  // A download pins the tracks it was pulled with, and only the record knows
  // them: resolving against the server media source hands back an index for a
  // stream the local file may not contain.
  const downloadedTracks =
    isOffline && item?.Id
      ? getDownloadedItemById(item.Id)?.userData
      : undefined;
  const { settings } = useSettings();
  const navigation = useNavigation();
  // A Live TV program has the Cast button alone.
  const headerHasButtons = useHeaderHasButtons(item?.Type !== "Program");
  const insets = useSafeAreaInsets();
  const [user] = useAtom(userAtom);

  // A movie's wide picture, or its poster when it has none; an episode's still.
  const headerImageKind =
    item?.Type === "Movie" && item.BackdropImageTags?.length
      ? "backdrop"
      : "primary";
  const { tint, buttonColors } = usePictureTint(item, headerImageKind);
  // An episode has its show's logo: its own name is what tells it apart.
  const logoUrl = useMemo(
    () =>
      item?.Type === "Movie"
        ? getItemImageUrl(api, item, "logo", { height: LOGO_HEIGHT })
        : null,
    [api, item],
  );
  const detailsSheet = useRef<BottomSheetModal>(null);
  const showDetails = useCallback(() => detailsSheet.current?.present(), []);

  const { width: windowWidth } = usePageDimensions();

  const headerHeight = useTintedHeaderHeight();
  const headerBacking = useHeaderBacking();
  const { isClockOnLight, onDisplay } = useIsClockOnLight(
    item,
    headerImageKind,
    { width: windowWidth, height: headerHeight },
    { enabled: !isOffline, showsBlurhash: true },
  );

  const [selectedOptions, setSelectedOptions] = useState<
    SelectedOptions | undefined
  >(undefined);

  // On Jellyfin 12 each version keeps its own resume point and played state.
  // A downloaded item keeps the page as it was: Play can open the download,
  // whose position is the item's, not the selected version's.
  const isDownloaded = !!item?.Id && !!getDownloadedItemById(item.Id);
  const { versionItem, isPending: isVersionPending } = useVersionItemState(
    item,
    itemWithSources?.MediaSources,
    isDownloaded ? undefined : selectedOptions?.mediaSource?.Id,
  );
  const { handoffItem: playButtonItem, loadCompleteItem } =
    useCompleteItemHandoff(item, itemWithSources, versionItem, isOffline);

  // Use itemWithSources for play settings since it has MediaSources data
  const {
    defaultAudioIndex,
    defaultBitrate,
    defaultMediaSource,
    defaultSubtitleIndex,
  } = useDefaultPlaySettings(itemWithSources ?? item, settings);

  // Needs to automatically change the selected to the default values for default indexes.
  useEffect(() => {
    setSelectedOptions(() => ({
      bitrate: defaultBitrate,
      mediaSource: defaultMediaSource ?? undefined,
      subtitleIndex:
        downloadedTracks?.subtitleStreamIndex ?? defaultSubtitleIndex ?? -1,
      audioIndex: downloadedTracks?.audioStreamIndex ?? defaultAudioIndex,
    }));
  }, [
    defaultAudioIndex,
    defaultBitrate,
    defaultSubtitleIndex,
    defaultMediaSource,
    downloadedTracks,
  ]);

  useEffect(() => {
    // An episode picked in the season row is on the page before its sources
    // and its own state are. The buttons there still belong to the one before
    // it.
    if (!headerHasButtons || !itemWithSources || isItemProvisional) {
      navigation.setOptions({ headerRight: undefined });
    } else if (!Platform.isTV) {
      navigation.setOptions({
        headerRight: () =>
          item && (
            <HeaderBacking backing={headerBacking}>
              <HeaderButtonGroup>
                <OutputButton offline={isOffline} />
                {/* Until the selected version's own state is in, the
                  toggle would mark the primary version instead. */}
                {item.Type !== "Program" && (
                  <PlayedStatus
                    items={[versionItem ?? item]}
                    size='large'
                    pointerEvents={isVersionPending ? "none" : "auto"}
                  />
                )}
                {item.Type !== "Program" && <AddToFavorites item={item} />}
                {item.Type !== "Program" && (
                  <ItemMoreMenu
                    item={item}
                    // A group plays from the server: a downloaded copy has
                    // nothing to start one with.
                    canSyncPlay={!isOffline}
                    // Sends the item's id to another session as a Play command.
                    // The server expands a container into its items on the way,
                    // so only an unplayable leaf (a Book, a Photo) has nothing
                    // to offer the other session.
                    canPlayRemotely={
                      canPlayInRemoteSession(item) &&
                      !!user?.Policy?.IsAdministrator &&
                      !settings.hideRemoteSessionButton
                    }
                    canAddToWatchlist={
                      !!settings.streamyStatsServerUrl &&
                      !settings.hideWatchlistsTab
                    }
                  />
                )}
              </HeaderButtonGroup>
            </HeaderBacking>
          ),
      });
    }
  }, [
    item,
    versionItem,
    isVersionPending,
    navigation,
    user,
    itemWithSources,
    isItemProvisional,
    isOffline,
    headerHasButtons,
    settings.hideRemoteSessionButton,
    settings.streamyStatsServerUrl,
    settings.hideWatchlistsTab,
    headerBacking,
  ]);

  if (!item || !selectedOptions) return null;

  const hasDetails =
    !isOffline && !!selectedOptions.mediaSource?.MediaStreams?.length;

  return (
    <View className='flex-1 relative'>
      <ParallaxScrollView
        className='flex-1'
        headerHeight={headerHeight}
        headerImage={
          <View style={[{ flex: 1 }]}>
            <ItemImage
              kind={headerImageKind}
              item={item}
              width={windowWidth}
              height={headerHeight}
              onDisplay={onDisplay}
              style={{
                width: "100%",
                height: "100%",
              }}
            />
          </View>
        }
        tint={tint}
        headerOverPicture
        headerBacking={headerBacking}
        isClockOnLight={isClockOnLight}
      >
        {/* The picture and its color reach the edges, what is read does not. */}
        <View
          className='flex flex-col bg-transparent shrink'
          style={{ paddingLeft: insets.left, paddingRight: insets.right }}
        >
          <View className='flex flex-col px-4 w-full pt-2 mb-2 shrink'>
            <ItemHeader item={item} logoUrl={logoUrl} pageColor={tint?.top} />

            {/* A Book, a Season or a folder can land on this page (home
                rows, the libraries tab, a deep link) but has no stream:
                say so rather than offer a Play button that cannot work. */}
            {isPlayableItem(item) ? (
              <View
                className='flex-row justify-center items-center mb-2'
                style={PLAY_ROW}
              >
                {/* Nothing to fetch for an item with no file, nor for a
                    program on Live TV. */}
                {!hasNoSource(item) && item.Type !== "Program" && (
                  <DownloadPageItem
                    item={itemWithSources ?? item}
                    isPending={!itemWithSources}
                  />
                )}
                <PlayButton
                  selectedOptions={selectedOptions}
                  item={playButtonItem ?? item}
                  itemIsComplete={!!itemWithSources}
                  loadCompleteItem={loadCompleteItem}
                  colors={buttonColors}
                  // The resume point shown is still the primary version's, or
                  // the one the season row was loaded with.
                  disabled={isVersionPending || isItemProvisional}
                />
                <SyncPlayQueueButton
                  items={[item]}
                  color={TINTED_ROUND_BUTTON_COLOR}
                  iconColor={Colors.foreground}
                />
                {/* It waits on the full item: after a failure it would spin
                    for good. */}
                {!isOffline && !itemWithSourcesFailed && (
                  <MediaSourceButton
                    selectedOptions={selectedOptions}
                    setSelectedOptions={setSelectedOptions}
                    item={itemWithSources}
                    onShowDetails={hasDetails ? showDetails : undefined}
                  />
                )}
              </View>
            ) : (
              <UnplayableNotice item={item} className='mb-2' />
            )}
          </View>
          <OverviewText
            text={item.Overview}
            lines={OVERVIEW_LINES}
            className='px-4 mt-2 mb-5'
          />

          {item.Type === "Episode" && (
            <SeasonEpisodesCarousel
              item={item}
              title={item.SeasonName ?? undefined}
            />
          )}

          {hasDetails && selectedOptions.mediaSource && (
            <ItemTechnicalDetailsSheet
              ref={detailsSheet}
              source={selectedOptions.mediaSource}
            />
          )}

          {!!item.Genres?.length && (
            <Text className='text-white/70 text-sm px-4 mb-4'>
              {item.Genres.join(" · ")}
            </Text>
          )}

          <ItemCredits people={item.People} className='px-4 mb-4' />

          {item.Type !== "Program" && (
            <>
              {item.Type === "Episode" && !isOffline && (
                <CurrentSeries item={item} className='mb-2' />
              )}

              <ItemPeopleSections item={item} />

              {!isOffline && <ItemCollections itemId={item.Id} />}

              {!isOffline && <SimilarItems item={item} />}
            </>
          )}
        </View>
      </ParallaxScrollView>
    </View>
  );
};

// Memoize the mobile component
const MemoizedItemContentMobile = React.memo(ItemContentMobile);

// Exported component that renders TV or mobile version based on platform
export const ItemContent: React.FC<ItemContentProps> = (props) => {
  if (Platform.isTV && ItemContentTV) {
    return <ItemContentTV {...props} />;
  }
  return <MemoizedItemContentMobile {...props} />;
};
