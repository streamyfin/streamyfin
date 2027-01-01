import { LinearGradient } from "expo-linear-gradient";
import {
  HeaderHeightContext,
  NavigationContext,
} from "expo-router/react-navigation";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type NativeScrollEvent,
  Platform,
  StyleSheet,
  View,
  type ViewProps,
} from "react-native";
import Animated, {
  type AnimatedRef,
  FadeIn,
  FadeOut,
  interpolate,
  type SharedValue,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollViewOffset,
  useSharedValue,
} from "react-native-reanimated";
import { Colors } from "@/constants/Colors";
import { LOGO_HEIGHT } from "@/constants/Images";
import { PICTURE_OVERLAP } from "@/constants/TintedPage";
import { ClearHeaderContext, useHeaderScrolled } from "@/hooks/useClearHeader";
import { useDarkClock } from "@/hooks/useDarkClock";
import { useAdjustedListBottomInset } from "@/hooks/useSafeAreaInsets";
import { withAlpha } from "@/utils/color";

/**
 * The page's scroll, for content that follows it, such as a header that stays
 * in view while its section passes. Null outside a parallax page.
 */
export interface ParallaxScroll {
  /** How far the page has scrolled, as the page is drawn. */
  offset: SharedValue<number>;
  /** The scroll view, to measure or to scroll. */
  view: AnimatedRef<Animated.ScrollView>;
  /**
   * A mark at the top of the scrolled content. A view measured with it gets
   * its place in the content: both measures read the same layout, so they
   * share its scroll position, which trails the one the page is drawn at.
   */
  origin: AnimatedRef<Animated.View>;
}

export const ParallaxScrollContext = createContext<ParallaxScroll | null>(null);

/** Height of the header when a page does not set its own, in layout points. */
export const PARALLAX_HEADER_HEIGHT = 400;

interface Props extends ViewProps {
  headerImage: ReactElement;
  logo?: ReactElement;
  episodePoster?: ReactElement;
  headerHeight?: number;
  onEndReached?: (() => void) | null | undefined;
  /**
   * Whether the picture is light behind Android's clock, which is white by
   * itself, once the page's scroll has moved it up by `shift`. Without it the
   * picture is a little darker there.
   */
  isClockOnLight?: (shift: number) => boolean;
  /** Colors the page fades to under its picture, on its way to black. */
  tint?: { top: string; bottom: string } | null;
}

/** How far down the page the tint has turned black. */
const TINT_HEIGHT = 620;
const TINT_FADE_TOP = -170;
const TINT_FADE_BOTTOM = 40;
const TINT_FADE_MS = 250;

/** How much of the page's scroll the picture stays behind by. */
const PICTURE_LAG = 0.75;
/** Steps the picture's move is told in, or every scroll event draws the page. */
const CLOCK_SHIFT_STEP = 8;

/** Of the picture of a page that can't tell how light it is: Seerr's. */
const CLOCK_SHADE_ALPHA = 0.45;

/** How far above the end of the picture the highest title starts: a logo. */
const TITLE_RISE = 90;

export const ParallaxScrollView: React.FC<PropsWithChildren<Props>> = ({
  children,
  headerImage,
  episodePoster,
  headerHeight = PARALLAX_HEADER_HEIGHT,
  logo,
  onEndReached,
  isClockOnLight,
  tint,
  ...props
}: Props) => {
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const originRef = useAnimatedRef<Animated.View>();
  const bottomInset = useAdjustedListBottomInset();
  const headerInset = useContext(HeaderHeightContext) ?? 0;
  // iOS insets the page by its header, and the picture is drawn up under it.
  // Left to itself the inset came and went: react-native-screens adds it to a
  // scroll view that is there when the page opens, not to one that comes once
  // its data has loaded. With it, iOS also knows the page is at its top, and
  // does not blur the picture there.
  const topInset = Platform.OS === "ios" ? headerInset : 0;
  // Nothing tells where the page is until it scrolls: at rest it is at the top.
  const restingOffset = useSharedValue(-topInset);
  const scrollOffset = useScrollViewOffset(scrollRef, restingOffset);
  // The stack's soft blur under the header reaches a scroll view that is there
  // when the page opens. One that comes with its data gets it when the option
  // changes, so it changes on a side that never scrolls, a frame later: within
  // the frame the scroll view is not in place yet.
  const navigation = useContext(NavigationContext);
  useEffect(() => {
    if (Platform.OS !== "ios" || Platform.isTV) return;
    const frame = requestAnimationFrame(() =>
      navigation?.setOptions({
        scrollEdgeEffects: { top: "soft", left: "soft" },
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [navigation]);
  // Android's clock is dark on a light picture, until the title gets there: what
  // comes after it passes behind a shade instead.
  const [isTitleUnderHeader, setIsTitleUnderHeader] = useState(false);
  const followsHeader = useContext(ClearHeaderContext) !== null;
  const lastOffset = useRef(0);
  const titleOffset = headerHeight - TITLE_RISE - headerInset;
  // Turned, the phone moves the title without a scroll.
  useEffect(() => {
    setIsTitleUnderHeader(lastOffset.current > titleOffset);
  }, [titleOffset]);
  useHeaderScrolled(isTitleUnderHeader);
  const [pictureShift, setPictureShift] = useState(0);
  const isClockDark = useMemo(
    () =>
      followsHeader && !isTitleUnderHeader && !!isClockOnLight?.(pictureShift),
    [followsHeader, isTitleUnderHeader, isClockOnLight, pictureShift],
  );
  useDarkClock(isClockDark);
  const scroll = useMemo(
    () => ({ offset: scrollOffset, view: scrollRef, origin: originRef }),
    [scrollOffset, scrollRef, originRef],
  );

  const headerAnimatedStyle = useAnimatedStyle(() => {
    return {
      transform: [
        {
          translateY: interpolate(
            scrollOffset.value + topInset,
            [-headerHeight, 0, headerHeight],
            [-headerHeight / 2, 0, headerHeight * PICTURE_LAG],
          ),
        },
        {
          scale: interpolate(
            scrollOffset.value + topInset,
            [-headerHeight, 0, headerHeight],
            [2, 1, 1],
          ),
        },
      ],
    };
  });

  // The picture leaves under the clock: its shade stays.
  const clockShadeStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: Math.max(0, scrollOffset.value) * (1 - PICTURE_LAG) },
    ],
  }));

  function isCloseToBottom({
    layoutMeasurement,
    contentOffset,
    contentSize,
  }: NativeScrollEvent) {
    return (
      layoutMeasurement.height + contentOffset.y >= contentSize.height - 20
    );
  }

  return (
    <View className='flex-1' {...props}>
      <Animated.ScrollView
        style={{
          position: "relative",
        }}
        ref={scrollRef}
        contentInsetAdjustmentBehavior='automatic'
        scrollEventThrottle={16}
        onScroll={(e) => {
          if (isCloseToBottom(e.nativeEvent)) onEndReached?.();
          if (!followsHeader) return;
          lastOffset.current = e.nativeEvent.contentOffset.y;
          const isUnder = lastOffset.current > titleOffset;
          setIsTitleUnderHeader(isUnder);
          if (isUnder) return;
          const shift = lastOffset.current * (1 - PICTURE_LAG);
          setPictureShift(
            Math.round(shift / CLOCK_SHIFT_STEP) * CLOCK_SHIFT_STEP,
          );
        }}
      >
        <Animated.View ref={originRef} collapsable={false} />
        {logo && (
          <View
            style={{
              top: headerHeight - topInset - 200,
              height: LOGO_HEIGHT,
            }}
            className='absolute left-0 w-full z-40 px-4 flex justify-center items-center'
          >
            {logo}
          </View>
        )}

        <Animated.View
          style={[
            {
              height: headerHeight,
              marginTop: -topInset,
              backgroundColor: Colors.black,
            },
            headerAnimatedStyle,
          ]}
        >
          {headerImage}
          {followsHeader && !isClockOnLight && (
            <Animated.View
              testID='picture-clock-shade'
              pointerEvents='none'
              style={[
                {
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  height: headerInset,
                },
                clockShadeStyle,
              ]}
            >
              <LinearGradient
                colors={[
                  withAlpha(Colors.black, CLOCK_SHADE_ALPHA),
                  withAlpha(Colors.black, 0),
                ]}
                style={StyleSheet.absoluteFill}
              />
            </Animated.View>
          )}
        </Animated.View>

        <View
          style={{
            top: -PICTURE_OVERLAP,
            // Clear the translucent tab bar so the last section stays readable
            paddingBottom: bottomInset + 32,
          }}
          className='relative flex-1 bg-transparent'
        >
          {/* Black under the tint would show as a dark band where a bright
              picture fades, so it leaves as the tint comes. */}
          {!tint && (
            <Animated.View
              testID='parallax-fade'
              exiting={FadeOut.duration(TINT_FADE_MS)}
              pointerEvents='none'
              style={StyleSheet.absoluteFill}
            >
              <LinearGradient
                colors={["transparent", Colors.black]}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: -150,
                  height: 200,
                }}
              />
            </Animated.View>
          )}
          <View
            // Background Linear Gradient
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: PICTURE_OVERLAP,
              height: "100%",
              backgroundColor: Colors.black,
            }}
          />
          {tint && (
            <Animated.View
              testID='parallax-tint'
              entering={FadeIn.duration(TINT_FADE_MS)}
              pointerEvents='none'
              style={StyleSheet.absoluteFill}
            >
              <LinearGradient
                colors={[withAlpha(tint.top, 0), tint.top]}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: TINT_FADE_TOP,
                  height: TINT_FADE_BOTTOM - TINT_FADE_TOP,
                }}
              />
              <LinearGradient
                colors={[tint.top, tint.bottom, Colors.black]}
                locations={[0, 0.6, 1]}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: TINT_FADE_BOTTOM,
                  height: TINT_HEIGHT,
                }}
              />
            </Animated.View>
          )}
          <ParallaxScrollContext.Provider value={scroll}>
            {children}
          </ParallaxScrollContext.Provider>
        </View>
      </Animated.ScrollView>
    </View>
  );
};
