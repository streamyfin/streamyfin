import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { LinearGradient } from "expo-linear-gradient";
import { useAtomValue } from "jotai";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Easing,
  FlatList,
  Platform,
  Pressable,
  useWindowDimensions,
  View,
} from "react-native";
import { ProgressBar } from "@/components/common/ProgressBar";
import { Image, prefetchServerImage } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { getItemNavigation } from "@/components/common/TouchableItemRouter";
import { TVFocusBorder } from "@/components/tv/TVFocusBorder";
import {
  type ScaledTVSizes,
  TV_BACKDROP_CROSSFADE_MS,
  TV_BACKDROP_DEBOUNCE_MS,
  useScaledTVSizes,
} from "@/constants/TVSizes";
import {
  tvTypographyScaleAtom,
  useScaledTVTypography,
} from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom } from "@/providers/JellyfinProvider";
import { episodeCode } from "@/utils/episodeLabel";
import {
  getItemImageUrl,
  resolveItemImageUrl,
} from "@/utils/jellyfin/image/getItemImageUrl";
import { scaleSize } from "@/utils/scaleSize";
import { plainText } from "@/utils/textTools";
import { runtimeTicksToMinutes } from "@/utils/time";
import {
  getTVHeroLayout,
  TV_HERO_SUMMARY_GAP,
  TV_HERO_SUMMARY_LINE_HEIGHT,
  TV_HERO_SUMMARY_LINES,
  TV_HERO_TEXT_FADE_DISTANCE,
  TV_HERO_TITLE_GAP,
} from "./tvHeroLayout";

interface TVHeroCarouselProps {
  items: BaseItemDto[];
  onItemFocus?: (item: BaseItemDto) => void;
  onItemLongPress?: (item: BaseItemDto) => void;
  /** Whether the first card asks for the initial focus (Home's first mount). */
  takesInitialFocus?: boolean;
  /** How far the page is scrolled. */
  scrollY?: Animated.Value;
}

interface HeroCardProps {
  item: BaseItemDto;
  isFirst: boolean;
  sizes: ScaledTVSizes;
  onFocus: (item: BaseItemDto) => void;
  onPress: (item: BaseItemDto) => void;
  onLongPress?: (item: BaseItemDto) => void;
}

const HeroCard: React.FC<HeroCardProps> = React.memo(
  ({ item, isFirst, sizes, onFocus, onPress, onLongPress }) => {
    const api = useAtomValue(apiAtom);
    const [focused, setFocused] = useState(false);
    const scale = useRef(new Animated.Value(1)).current;
    const borderRadius = scaleSize(24);

    const poster = useMemo(
      () =>
        resolveItemImageUrl(api, item, "wide", {
          width: sizes.posters.episode,
          height: (sizes.posters.episode * 9) / 16,
        }),
      [api, item, sizes.posters.episode],
    );
    const posterUrl = poster?.url;
    const posterSource = useMemo(
      () => (posterUrl ? { uri: posterUrl } : undefined),
      [posterUrl],
    );

    const animateTo = useCallback(
      (value: number) =>
        Animated.timing(scale, {
          toValue: value,
          duration: 150,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }).start(),
      [scale],
    );

    const handleFocus = useCallback(() => {
      setFocused(true);
      animateTo(sizes.animation.focusScale);
      onFocus(item);
    }, [animateTo, onFocus, item, sizes.animation.focusScale]);

    const handleBlur = useCallback(() => {
      setFocused(false);
      animateTo(1);
    }, [animateTo]);

    const handlePress = useCallback(() => {
      onPress(item);
    }, [onPress, item]);

    const handleLongPress = useCallback(() => {
      onLongPress?.(item);
    }, [onLongPress, item]);

    return (
      <Pressable
        onPress={handlePress}
        onLongPress={handleLongPress}
        onFocus={handleFocus}
        onBlur={handleBlur}
        hasTVPreferredFocus={isFirst}
        style={{ marginRight: sizes.gaps.item }}
      >
        <Animated.View
          style={{
            width: sizes.posters.episode,
            aspectRatio: 16 / 9,
            backgroundColor: "#1a1a1a",
            borderRadius,
            transform: [{ scale }],
            shadowColor: "#FFFFFF",
            shadowOffset: { width: 0, height: 0 },
            shadowOpacity: focused ? 0.6 : 0,
            shadowRadius: focused ? scaleSize(20) : 0,
          }}
        >
          <View style={{ flex: 1, borderRadius, overflow: "hidden" }}>
            {posterSource ? (
              <Image
                source={posterSource}
                style={{ width: "100%", height: "100%" }}
                contentFit='cover'
                recyclingKey={item.Id}
                cachePolicy='memory-disk'
                priority='high'
                placeholder={
                  poster?.ref.blurhash
                    ? { blurhash: poster.ref.blurhash }
                    : undefined
                }
              />
            ) : (
              <View
                style={{
                  width: "100%",
                  height: "100%",
                  backgroundColor: "rgba(255,255,255,0.1)",
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                <Ionicons
                  name='film-outline'
                  size={scaleSize(48)}
                  color='rgba(255,255,255,0.3)'
                />
              </View>
            )}
            <ProgressBar item={item} />
          </View>
          {focused && <TVFocusBorder borderRadius={borderRadius} />}
        </Animated.View>
      </Pressable>
    );
  },
);

const useHeroBoxLayout = (sizes: ScaledTVSizes) => {
  const { top: topInset } = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const typography = useScaledTVTypography();
  const scale = useAtomValue(tvTypographyScaleAtom);
  // The backdrop fills the whole hero, what is under the tab bar included.
  const { height, cardsBottom, textGap, textLeavesOnScroll } = getTVHeroLayout({
    scale,
    os: Platform.OS === "android" ? "android" : "ios",
    windowHeight,
    topInset,
    heroHeight: sizes.padding.heroHeight,
    typography,
    poster: sizes.posters.poster,
    episode: sizes.posters.episode,
    smallGap: sizes.gaps.small,
  });
  return {
    heroBoxHeight: height,
    cardsBottom,
    textGap,
    textLeavesOnScroll,
    windowWidth,
  };
};

export const TVHeroCarouselSkeleton = () => {
  const { heroBoxHeight } = useHeroBoxLayout(useScaledTVSizes());
  return (
    <View
      testID='tv-hero-carousel-skeleton'
      accessible={false}
      focusable={false}
      style={{
        height: heroBoxHeight,
        width: "100%",
        backgroundColor: "#1a1a1a",
      }}
    />
  );
};

const TVHeroCarouselComponent: React.FC<TVHeroCarouselProps> = ({
  items,
  onItemFocus,
  onItemLongPress,
  takesInitialFocus = true,
  scrollY,
}) => {
  const typography = useScaledTVTypography();
  const sizes = useScaledTVSizes();
  const api = useAtomValue(apiAtom);
  const router = useRouter();
  const {
    heroBoxHeight,
    cardsBottom,
    textGap,
    textLeavesOnScroll,
    windowWidth,
  } = useHeroBoxLayout(sizes);
  const textOpacity = useMemo(
    () =>
      textLeavesOnScroll && scrollY
        ? scrollY.interpolate({
            inputRange: [0, scaleSize(TV_HERO_TEXT_FADE_DISTANCE)],
            outputRange: [1, 0],
            extrapolate: "clamp",
          })
        : 1,
    [textLeavesOnScroll, scrollY],
  );

  // Active item for featured display (debounced)
  const heroItems = useMemo(() => items.slice(0, 8), [items]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(
    () => items[0]?.Id ?? null,
  );
  const activeItem = useMemo(
    () =>
      (selectedItemId
        ? heroItems.find((item) => item.Id === selectedItemId)
        : undefined) ??
      heroItems[0] ??
      null,
    [heroItems, selectedItemId],
  );
  useEffect(() => {
    if (
      !selectedItemId ||
      !heroItems.some((item) => item.Id === selectedItemId)
    ) {
      setSelectedItemId(heroItems[0]?.Id ?? null);
    }
  }, [heroItems, selectedItemId]);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const logoHeight = scaleSize(100);

  // Get backdrop URL for active item
  const backdrop = useMemo(
    () =>
      resolveItemImageUrl(api, activeItem, "backdrop", {
        width: windowWidth,
        height: heroBoxHeight,
      }),
    [api, activeItem, windowWidth, heroBoxHeight],
  );
  const backdropUrl = backdrop?.url ?? null;
  const backdropPlaceholder = backdrop?.ref.blurhash
    ? { blurhash: backdrop.ref.blurhash }
    : undefined;

  // Crossfade animation state
  const activeLayerRef = useRef<0 | 1>(0);
  const activeAnimationRef = useRef<Animated.CompositeAnimation | null>(null);
  // Set from the fade-out for an item with no image until the next crossfade.
  const isFadingOutRef = useRef(false);
  const [layer0Url, setLayer0Url] = useState(backdropUrl);
  const [layer1Url, setLayer1Url] = useState<string | null>(null);
  const layer0Opacity = useRef(new Animated.Value(backdropUrl ? 1 : 0)).current;
  const layer1Opacity = useRef(new Animated.Value(0)).current;
  // An interrupted fade can leave the active layer only partially visible.
  const displayedBackdropUrl = useRef(backdropUrl);

  useEffect(
    () => () => {
      activeAnimationRef.current?.stop();
      activeAnimationRef.current = null;
    },
    [],
  );

  // Get logo URL for active item
  const logoUrl = useMemo(() => {
    if (!activeItem) return null;
    return getItemImageUrl(api, activeItem, "logo", {
      height: logoHeight,
    });
  }, [api, activeItem, logoHeight]);

  // Crossfade effect for backdrop
  useEffect(() => {
    let isCancelled = false;
    const cleanup = () => {
      isCancelled = true;
    };
    const stopActiveAnimation = () => {
      activeAnimationRef.current?.stop();
      activeAnimationRef.current = null;
    };

    if (backdropUrl && displayedBackdropUrl.current === backdropUrl) return;

    // An item with no image takes the previous item's backdrop away with it,
    // as jellyfin-web clears its backdrop.
    if (!backdropUrl) {
      displayedBackdropUrl.current = null;
      stopActiveAnimation();
      isFadingOutRef.current = true;
      const animation = Animated.parallel([
        Animated.timing(layer0Opacity, {
          toValue: 0,
          duration: TV_BACKDROP_CROSSFADE_MS,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(layer1Opacity, {
          toValue: 0,
          duration: TV_BACKDROP_CROSSFADE_MS,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]);
      activeAnimationRef.current = animation;
      animation.start(({ finished }) => {
        if (activeAnimationRef.current === animation) {
          activeAnimationRef.current = null;
        }
        // Cancellation only means another backdrop was focused; this fade can
        // still finish while the next image prefetches.
        if (!finished) return;
        setLayer0Url(null);
        setLayer1Url(null);
      });
      return cleanup;
    }

    const performCrossfade = async () => {
      // Disk-only prefetch: backdrops are ~8MB decoded ARGB; keeping them
      // out of the memory cache avoids bloat when the user cycles through
      // hero items quickly.
      try {
        await prefetchServerImage(backdropUrl, api?.basePath, "disk");
      } catch {
        // Continue even if prefetch fails
      }

      if (isCancelled) return;

      const incomingLayer = activeLayerRef.current === 0 ? 1 : 0;
      const incomingOpacity =
        incomingLayer === 0 ? layer0Opacity : layer1Opacity;
      const outgoingOpacity =
        incomingLayer === 0 ? layer1Opacity : layer0Opacity;

      stopActiveAnimation();
      // Settle the retained layer fully visible so a transition cancelled
      // during the 50 ms wait below never leaves it stuck mid-fade. A layer
      // that was fading out stays as it is: brightening it again would flash.
      if (!isFadingOutRef.current) outgoingOpacity.setValue(1);
      incomingOpacity.setValue(0);

      if (incomingLayer === 0) {
        setLayer0Url(backdropUrl);
      } else {
        setLayer1Url(backdropUrl);
      }

      await new Promise((resolve) => setTimeout(resolve, 50));

      if (isCancelled) return;

      activeLayerRef.current = incomingLayer;
      isFadingOutRef.current = false;
      displayedBackdropUrl.current = null;
      stopActiveAnimation();
      const animation = Animated.parallel([
        Animated.timing(incomingOpacity, {
          toValue: 1,
          duration: TV_BACKDROP_CROSSFADE_MS,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(outgoingOpacity, {
          toValue: 0,
          duration: TV_BACKDROP_CROSSFADE_MS,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]);
      activeAnimationRef.current = animation;
      animation.start(({ finished }) => {
        if (activeAnimationRef.current === animation) {
          activeAnimationRef.current = null;
        }
        if (!isCancelled && finished) {
          displayedBackdropUrl.current = backdropUrl;
        }
      });
    };

    performCrossfade();

    return cleanup;
  }, [backdropUrl, api?.basePath, layer0Opacity, layer1Opacity]);

  // Handle card focus with debounce
  const handleCardFocus = useCallback(
    (item: BaseItemDto) => {
      // Clear any pending debounce timer
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      // Set new timer to update active item after debounce delay
      debounceTimerRef.current = setTimeout(() => {
        setSelectedItemId(item.Id ?? null);
        onItemFocus?.(item);
      }, TV_BACKDROP_DEBOUNCE_MS);
    },
    [onItemFocus],
  );

  // Handle card press - navigate to item
  const handleCardPress = useCallback(
    (item: BaseItemDto) => {
      const navigation = getItemNavigation(item, "(home)");
      router.push(navigation as any);
    },
    [router],
  );

  // Get metadata for active item
  const year = activeItem?.ProductionYear;
  const duration = activeItem?.RunTimeTicks
    ? runtimeTicksToMinutes(activeItem.RunTimeTicks)
    : null;
  const hasProgress = (activeItem?.UserData?.PlaybackPositionTicks ?? 0) > 0;
  const playedPercent = activeItem?.UserData?.PlayedPercentage ?? 0;

  // Get display title
  const displayTitle = useMemo(() => {
    if (!activeItem) return "";
    if (activeItem.Type === "Episode") {
      return activeItem.SeriesName || activeItem.Name || "";
    }
    return activeItem.Name || "";
  }, [activeItem]);

  // Get subtitle for episodes
  const episodeSubtitle = useMemo(() => {
    if (activeItem?.Type !== "Episode") return null;
    return (
      [episodeCode(activeItem, " "), activeItem.Name]
        .filter(Boolean)
        .join(" · ") || null
    );
  }, [activeItem]);

  // Memoize renderItem for FlatList
  const renderHeroCard = useCallback(
    ({ item, index }: { item: BaseItemDto; index: number }) => (
      <HeroCard
        item={item}
        isFirst={takesInitialFocus && index === 0}
        sizes={sizes}
        onFocus={handleCardFocus}
        onPress={handleCardPress}
        onLongPress={onItemLongPress}
      />
    ),
    [
      handleCardFocus,
      handleCardPress,
      onItemLongPress,
      sizes,
      takesInitialFocus,
    ],
  );

  // Memoize keyExtractor
  const keyExtractor = useCallback((item: BaseItemDto) => item.Id!, []);

  if (items.length === 0) return null;

  return (
    <View
      style={{
        height: heroBoxHeight,
        width: "100%",
      }}
    >
      {/* Backdrop layers with crossfade */}
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
        }}
      >
        {/* Layer 0 */}
        <Animated.View
          style={{
            position: "absolute",
            width: "100%",
            height: "100%",
            opacity: layer0Opacity,
          }}
        >
          {layer0Url && (
            <Image
              source={{ uri: layer0Url }}
              style={{ width: "100%", height: "100%" }}
              contentFit='cover'
              priority='high'
              cachePolicy='disk'
              placeholder={
                layer0Url === backdropUrl ? backdropPlaceholder : undefined
              }
            />
          )}
        </Animated.View>
        {/* Layer 1 */}
        <Animated.View
          style={{
            position: "absolute",
            width: "100%",
            height: "100%",
            opacity: layer1Opacity,
          }}
        >
          {layer1Url && (
            <Image
              source={{ uri: layer1Url }}
              style={{ width: "100%", height: "100%" }}
              contentFit='cover'
              priority='high'
              cachePolicy='disk'
              placeholder={
                layer1Url === backdropUrl ? backdropPlaceholder : undefined
              }
            />
          )}
        </Animated.View>

        {/* Gradient overlays */}
        <LinearGradient
          colors={["transparent", "rgba(0,0,0,0.5)", "rgba(0,0,0,0.95)"]}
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
          colors={["rgba(0,0,0,0.4)", "transparent"]}
          locations={[0, 1]}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            height: "40%",
          }}
        />
        {/* Horizontal gradient for left side text contrast */}
        <LinearGradient
          colors={["rgba(0,0,0,0.9)", "rgba(0,0,0,0.6)", "transparent"]}
          locations={[0, 0.5, 0.85]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: "70%",
          }}
        />
      </View>

      {/* Content overlay - text elements with padding */}
      <Animated.View
        testID='tv-hero-text'
        style={{
          position: "absolute",
          left: sizes.padding.horizontal,
          right: sizes.padding.horizontal,
          bottom:
            cardsBottom +
            sizes.posters.episode * (9 / 16) +
            sizes.gaps.small * 2 +
            textGap,
          opacity: textOpacity,
        }}
      >
        {/* Logo or Title */}
        {logoUrl ? (
          <Image
            source={{ uri: logoUrl }}
            style={{
              height: logoHeight,
              width: windowWidth * 0.35,
              marginBottom: scaleSize(16),
            }}
            contentFit='contain'
            contentPosition='left'
          />
        ) : (
          <Text
            style={{
              fontSize: typography.display,
              fontWeight: "bold",
              color: "#FFFFFF",
              marginBottom: scaleSize(TV_HERO_TITLE_GAP),
            }}
            numberOfLines={1}
          >
            {displayTitle}
          </Text>
        )}

        {/* Episode subtitle */}
        {episodeSubtitle && (
          <Text
            style={{
              fontSize: typography.body,
              color: "rgba(255,255,255,0.9)",
              marginBottom: scaleSize(TV_HERO_TITLE_GAP),
            }}
            numberOfLines={1}
          >
            {episodeSubtitle}
          </Text>
        )}

        {/* Description */}
        {activeItem?.Overview && (
          <Text
            style={{
              fontSize: typography.body,
              color: "rgba(255,255,255,0.8)",
              marginBottom: scaleSize(TV_HERO_SUMMARY_GAP),
              maxWidth: windowWidth * 0.5,
              lineHeight: typography.body * TV_HERO_SUMMARY_LINE_HEIGHT,
            }}
            numberOfLines={TV_HERO_SUMMARY_LINES}
          >
            {plainText(activeItem.Overview)}
          </Text>
        )}

        {/* Metadata badges */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: scaleSize(16),
          }}
        >
          {year && (
            <Text
              style={{
                fontSize: typography.callout,
                color: "rgba(255,255,255,0.8)",
              }}
            >
              {year}
            </Text>
          )}
          {duration && (
            <Text
              style={{
                fontSize: typography.callout,
                color: "rgba(255,255,255,0.8)",
              }}
            >
              {duration}
            </Text>
          )}
          {activeItem?.OfficialRating && (
            <View
              style={{
                paddingHorizontal: scaleSize(8),
                paddingVertical: scaleSize(2),
                borderRadius: scaleSize(4),
                borderWidth: scaleSize(1),
                borderColor: "rgba(255,255,255,0.5)",
              }}
            >
              <Text
                style={{
                  fontSize: typography.callout,
                  color: "rgba(255,255,255,0.8)",
                }}
              >
                {activeItem.OfficialRating}
              </Text>
            </View>
          )}
          {hasProgress && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: scaleSize(6),
              }}
            >
              <View
                style={{
                  width: scaleSize(60),
                  height: scaleSize(4),
                  backgroundColor: "rgba(255,255,255,0.3)",
                  borderRadius: scaleSize(2),
                  overflow: "hidden",
                }}
              >
                <View
                  style={{
                    width: `${playedPercent}%`,
                    height: "100%",
                    backgroundColor: "#FFFFFF",
                    borderRadius: 2,
                  }}
                />
              </View>
              <Text
                style={{
                  fontSize: typography.callout,
                  color: "rgba(255,255,255,0.8)",
                }}
              >
                {Math.round(playedPercent)}%
              </Text>
            </View>
          )}
        </View>
      </Animated.View>

      {/* Thumbnail carousel - edge-to-edge */}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: cardsBottom,
        }}
      >
        <FlatList
          horizontal
          data={heroItems}
          keyExtractor={keyExtractor}
          showsHorizontalScrollIndicator={false}
          style={{ overflow: "visible" }}
          contentContainerStyle={{
            paddingVertical: sizes.gaps.small,
            paddingLeft: sizes.padding.horizontal,
            paddingRight: sizes.padding.horizontal,
          }}
          // Below is a work around with the contentInset, same in infiniteScrollingCollectionList, if okay on apple remove
          // ListHeaderComponent={
          //   <View style={{ width: sizes.padding.horizontal }} />
          // }
          // contentInset={{
          //   left: sizes.padding.horizontal,
          //   right: sizes.padding.horizontal,
          // }}
          // contentOffset={{ x: -sizes.padding.horizontal, y: 0 }}
          // contentContainerStyle={{ paddingVertical: sizes.gaps.small }}
          renderItem={renderHeroCard}
          removeClippedSubviews={false}
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={3}
        />
      </View>
    </View>
  );
};

export const TVHeroCarousel = React.memo(TVHeroCarouselComponent);
