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
import { HeaderGradient } from "@/components/common/HeaderGradient";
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
/** iOS starts the list under the header by itself. */
const HEADER_ADDS_INSET = Platform.OS === "ios";
const COVER_MARGIN_TOP = 8;
const LIST_PADDING_BOTTOM = 24;
/**
 * Physical pixels of the cover its color is read from. Not the size it is drawn
 * at: that changes with the page's width, and each size would be read anew.
 */
const COLOR_IMAGE_WIDTH = 300;

/**
 * A page colored by its cover, an album or a playlist: the props of its list,
 * of the `CoverPageTop` the list starts with, and the options of its header.
 */
export const useCoverPage = (item: BaseItemDto | null | undefined) => {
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

  const paddingTop = HEADER_ADDS_INSET
    ? COVER_MARGIN_TOP
    : insets.top + HEADER_HEIGHT;
  // Where the header ends, from the top of the list. iOS insets the list by the
  // height it gives the header, so at rest its offset is minus exactly that.
  const nativeHeaderHeight = useHeaderHeight();
  const headerBottom = HEADER_ADDS_INSET ? nativeHeaderHeight : paddingTop;

  const imageUrl = useMemo(
    () => getItemImageUrl(api, item, "primary", { width: artworkSize }),
    [api, item, artworkSize],
  );
  const colorUrl = useMemo(
    () =>
      getItemImageUrl(api, item, "primary", {
        width: COLOR_IMAGE_WIDTH,
        pixels: true,
      }),
    [api, item],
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
      headerStyle: { backgroundColor: "transparent" },
      headerShadowVisible: false,
      // The shared dark scrim, once the cover passes under the clock and the
      // buttons. Before that it would only darken the cover's color.
      headerBackground:
        isCoverUnderHeader && !Platform.isTV
          ? () => <HeaderGradient />
          : undefined,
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
