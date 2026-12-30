import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useAtomValue } from "jotai";
import { useCallback, useMemo, useState } from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
} from "react-native";
import { Colors } from "@/constants/Colors";
import { useArtworkColor } from "@/hooks/useMiniPlayerTint";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import {
  useAdjustedListBottomInset,
  useSafeAreaInsets,
} from "@/hooks/useSafeAreaInsets";
import { squareArtworkSide } from "@/utils/artworkSize";
import { apiAtom } from "@/utils/atoms/api";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";

/** The cover's share of the page's short side. */
const ARTWORK_RATIO = 0.55;
/** The header under the status bar, with the back button. */
const HEADER_HEIGHT = 56;
const COVER_MARGIN_TOP = 8;
const LIST_PADDING_BOTTOM = 24;
/**
 * Physical pixels of the cover its color is read from. Not the size it is drawn
 * at: that changes with the page's width, and each size would be read anew.
 */
const COLOR_IMAGE_WIDTH = 300;

/**
 * A page colored by its cover, an album, a playlist or an artist: the props of
 * its list, of the `CoverPageTop` the list starts with, and the options of its
 * header. `cover` is the item the picture is of, when that is another one.
 */
export const useCoverPage = (
  item: BaseItemDto | null | undefined,
  cover: BaseItemDto | null | undefined = item,
) => {
  const api = useAtomValue(apiAtom);
  const insets = useSafeAreaInsets();
  const bottomInset = useAdjustedListBottomInset();
  const artworkSize = squareArtworkSide(usePageDimensions(), {
    ratio: ARTWORK_RATIO,
  });
  // The header takes over the name once the page's own top has scrolled under
  // it, the white Play button too: the title would not read on that.
  const [topHeight, setTopHeight] = useState(Number.POSITIVE_INFINITY);
  const [isTopHidden, setIsTopHidden] = useState(false);
  const [isCoverUnderHeader, setIsCoverUnderHeader] = useState(false);

  // iOS starts the list under the header by itself.
  const headerAddsInset = Platform.OS === "ios";
  const paddingTop = headerAddsInset
    ? COVER_MARGIN_TOP
    : insets.top + HEADER_HEIGHT;
  // Where the header ends, from the top of the list. iOS insets the list by the
  // height it gives the header, so at rest its offset is minus exactly that.
  const nativeHeaderHeight = useHeaderHeight();
  const headerBottom = headerAddsInset ? nativeHeaderHeight : paddingTop;

  const imageUrl = useMemo(
    () => getItemImageUrl(api, cover, "primary", { width: artworkSize }),
    [api, cover, artworkSize],
  );
  const colorUrl = useMemo(
    () =>
      getItemImageUrl(api, cover, "primary", {
        width: COLOR_IMAGE_WIDTH,
        pixels: true,
      }),
    [api, cover],
  );
  const color = useArtworkColor(
    colorUrl,
    colorUrl ? getJellyfinHeadersForUrl(colorUrl, api?.basePath) : undefined,
  );

  const onScroll = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const underHeader = nativeEvent.contentOffset.y + headerBottom;
      setIsCoverUnderHeader(underHeader > paddingTop);
      setIsTopHidden(underHeader > topHeight);
    },
    [headerBottom, paddingTop, topHeight],
  );
  const onLayout = useCallback(
    ({ nativeEvent }: LayoutChangeEvent) =>
      setTopHeight(nativeEvent.layout.height),
    [],
  );

  const name = item?.Name ?? "";
  const headerOptions = useMemo(
    () => ({
      title: isTopHidden ? name : "",
      headerTransparent: true,
      // iOS blurs what scrolls under the header by itself, Android does not.
      headerStyle: {
        backgroundColor:
          Platform.OS === "android" && isCoverUnderHeader
            ? Colors.black
            : "transparent",
      },
      headerShadowVisible: false,
    }),
    [isTopHidden, isCoverUnderHeader, name],
  );

  return {
    headerOptions,
    listProps: {
      contentInsetAdjustmentBehavior: "automatic",
      onScroll,
      contentContainerStyle: {
        paddingBottom: bottomInset + LIST_PADDING_BOTTOM,
      },
    } as const,
    topProps: {
      name,
      imageUrl,
      artworkSize,
      // Without a cover there is no color to wait for.
      color: imageUrl ? color : null,
      paddingTop,
      onLayout,
    },
  };
};
