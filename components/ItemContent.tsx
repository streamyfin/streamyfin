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
import { MUSIC_COVER_TINT_TONES } from "@/constants/Music";
import { TINTED_ROUND_BUTTON_COLOR } from "@/constants/TintedPage";
import { useCompleteItemHandoff } from "@/hooks/useCompleteItemHandoff";
import useDefaultPlaySettings from "@/hooks/useDefaultPlaySettings";
import { useHeaderHasButtons } from "@/hooks/useHeaderHasButtons";
import { useArtworkColor } from "@/hooks/useMiniPlayerTint";
import { useOrientation } from "@/hooks/useOrientation";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useVersionItemState } from "@/hooks/useVersionItem";
import * as ScreenOrientation from "@/packages/expo-screen-orientation";
import { useDownload } from "@/providers/DownloadProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { useSettings } from "@/utils/atoms/settings";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import {
  canPlayInRemoteSession,
  hasNoSource,
  isPlayableItem,
} from "@/utils/jellyfin/media/isPlayableItem";
import { remoteTint, tintedButtonColor } from "@/utils/remotePlayer/remoteTint";
import { ItemHeader } from "./ItemHeader";
import { ItemTechnicalDetailsSheet } from "./ItemTechnicalDetails";

const ItemContentTV = Platform.isTV
  ? require("./ItemContent.tv").ItemContentTV
  : null;

// Header heights, in layout points.
const HEADER_HEIGHT = 350;
const MOVIE_HEADER_HEIGHT = 400;
const LANDSCAPE_HEADER_HEIGHT = 230;

/** Physical pixels of the picture its color is read from. */
const COLOR_IMAGE_WIDTH = 300;
const OVERVIEW_LINES = 3;
/** A style, not a class: NativeWind makes `gap-*` of margins, and undoes `mt-*`. */
const PLAY_ROW = { gap: 14 };

export type SelectedOptions = {
  bitrate: Bitrate;
  mediaSource: MediaSourceInfo | undefined;
  audioIndex: number | undefined;
  subtitleIndex: number;
};

interface ItemContentProps {
  item?: BaseItemDto | null;
  itemWithSources?: BaseItemDto | null;
  isLoading?: boolean;
  /** The item is the season row's copy, shown until the page's own is loaded. */
  isItemProvisional?: boolean;
}

// Mobile-specific implementation
const ItemContentMobile: React.FC<ItemContentProps> = ({
  item,
  itemWithSources,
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
  const { orientation } = useOrientation();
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
  const colorUrl = useMemo(
    () =>
      item
        ? getItemImageUrl(api, item, headerImageKind, {
            width: COLOR_IMAGE_WIDTH,
            pixels: true,
          })
        : null,
    [api, item, headerImageKind],
  );
  const color = useArtworkColor(
    colorUrl,
    colorUrl ? getJellyfinHeadersForUrl(colorUrl, api?.basePath) : undefined,
  );
  // Nothing until the color is read, so the page never turns from one color
  // to another.
  const tint = useMemo(
    () =>
      color === undefined ? null : remoteTint(color, MUSIC_COVER_TINT_TONES),
    [color],
  );
  const buttonColors = useMemo(
    () => ({ primary: tintedButtonColor(color), text: "#000000" }),
    [color],
  );
  const detailsSheet = useRef<BottomSheetModal>(null);
  const showDetails = useCallback(() => detailsSheet.current?.present(), []);

  const [headerHeight, setHeaderHeight] = useState(HEADER_HEIGHT);
  const { width: windowWidth } = usePageDimensions();

  // The header image is requested for the portrait header in either
  // orientation. The orientation settles a render after mount, so a request
  // sized by the live header would be sent twice, and the portrait header is
  // the taller one: an image that covers it covers the landscape one too.
  const headerImageHeight =
    item?.Type === "Movie" ? MOVIE_HEADER_HEIGHT : HEADER_HEIGHT;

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
            <HeaderButtonGroup>
              <OutputButton offline={isOffline} />
              {/* A group plays from the server: a downloaded copy has
                  nothing to start one with. */}
              {/* Until the selected version's own state is in, the
                  toggle would mark the primary version instead. */}
              {item.Type !== "Program" && (
                <PlayedStatus
                  items={[versionItem ?? item]}
                  size='large'
                  pointerEvents={isVersionPending ? "none" : "auto"}
                />
              )}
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
  ]);

  useEffect(() => {
    if (item) {
      if (orientation !== ScreenOrientation.OrientationLock.PORTRAIT_UP)
        setHeaderHeight(LANDSCAPE_HEADER_HEIGHT);
      else if (item.Type === "Movie") setHeaderHeight(MOVIE_HEADER_HEIGHT);
      else setHeaderHeight(HEADER_HEIGHT);
    }
  }, [item, orientation]);

  if (!item || !selectedOptions) return null;

  return (
    <View
      className='flex-1 relative'
      style={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <ParallaxScrollView
        className='flex-1'
        headerHeight={headerHeight}
        headerImage={
          <View style={[{ flex: 1 }]}>
            <ItemImage
              kind={headerImageKind}
              item={item}
              width={windowWidth}
              height={headerImageHeight}
              style={{
                width: "100%",
                height: "100%",
              }}
            />
          </View>
        }
        tint={tint}
      >
        <View className='flex flex-col bg-transparent shrink'>
          <View className='flex flex-col px-4 w-full pt-2 mb-2 shrink'>
            <ItemHeader item={item} />

            {/* A Book, a Season or a folder can land on this page (home
                rows, the libraries tab, a deep link) but has no stream:
                say so rather than offer a Play button that cannot work. */}
            {isPlayableItem(item) ? (
              <View
                className='flex-row justify-center items-center mt-4 mb-2'
                style={PLAY_ROW}
              >
                {!isOffline && (
                  <MediaSourceButton
                    selectedOptions={selectedOptions}
                    setSelectedOptions={setSelectedOptions}
                    item={itemWithSources}
                    onShowDetails={showDetails}
                  />
                )}
                <PlayButton
                  fit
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
                  iconColor='white'
                />
                {/* Nothing to fetch for an item with no file. */}
                {!hasNoSource(item) && (
                  <DownloadPageItem item={itemWithSources ?? item} />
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

          {!isOffline &&
            selectedOptions.mediaSource?.MediaStreams &&
            selectedOptions.mediaSource.MediaStreams.length > 0 && (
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
