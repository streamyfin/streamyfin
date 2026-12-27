import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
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

  const imageUrl = useMemo(
    () => getItemImageUrl(api, item, "primary", { width: artworkSize }),
    [api, item, artworkSize],
  );
  const color = useArtworkColor(
    imageUrl,
    imageUrl ? getJellyfinHeadersForUrl(imageUrl, api?.basePath) : undefined,
  );

  const onScroll = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) =>
      setIsTopHidden(
        nativeEvent.contentOffset.y + insets.top + HEADER_HEIGHT > topHeight,
      ),
    [insets.top, topHeight],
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
      // The shared dark scrim, once songs pass under the title. Before that it
      // would cover the cover's color.
      headerBackground:
        isTopHidden && !Platform.isTV ? () => <HeaderGradient /> : undefined,
    }),
    [isTopHidden, name],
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
      paddingTop: HEADER_ADDS_INSET
        ? COVER_MARGIN_TOP
        : insets.top + HEADER_HEIGHT,
      onLayout,
    },
  };
};
