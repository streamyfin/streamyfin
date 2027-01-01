import { LinearGradient } from "expo-linear-gradient";
import { useRoute } from "expo-router";
import { useAtomValue, useSetAtom } from "jotai";
import { type PropsWithChildren, type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { I18nManager, Platform, StyleSheet, View } from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { HeaderButton } from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { Colors } from "@/constants/Colors";
import {
  HEADER_FILL,
  HEADER_SHADE_TAIL,
  HEADER_TITLE_FADE_MS,
} from "@/constants/Header";
import useRouter from "@/hooks/useAppRouter";
import { ClearHeaderContext } from "@/hooks/useClearHeader";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import {
  scrolledPagesAtom,
  setPageScrolledAtom,
} from "@/utils/atoms/scrolledPages";
import { withAlpha } from "@/utils/color";

/**
 * Android's header, as Google draws it over content: no bar, a fill behind each
 * button, and a title that leaves with the page's top. iOS has its glass and
 * insets its pages by itself, a TV has no header.
 *
 * https://m3.material.io/components/app-bars/guidelines (Behavior, Scrolling)
 */

/** Back. The Toolbar's own arrow can't have a fill, and sits lower than the other buttons. */
export const HeaderBackButton: React.FC = () => {
  const router = useRouter();
  const { t } = useTranslation();
  return (
    <HeaderButton
      placement='left'
      accessibilityRole='button'
      accessibilityLabel={t("common.back")}
      onPress={() => router.back()}
    >
      <View style={I18nManager.isRTL && styles.mirrored}>
        <HeaderIcon name='backArrow' />
      </View>
    </HeaderButton>
  );
};

/** The page's title, there while the page is at its top. */
const ClearHeaderTitle: React.FC<{ children: string }> = ({ children }) => {
  const { key } = useRoute();
  const isScrolled = useAtomValue(scrolledPagesAtom).has(key);
  const fade = useAnimatedStyle(() => ({
    opacity: withTiming(isScrolled ? 0 : 1, {
      duration: HEADER_TITLE_FADE_MS,
    }),
  }));
  if (!children) return null;
  return (
    <Animated.Text
      numberOfLines={1}
      accessibilityRole='header'
      style={[styles.title, fade]}
    >
      {children}
    </Animated.Text>
  );
};

/** Dark behind the whole clock, gone where the buttons start. */
const SHADE = [0.85, 0.75, 0].map((alpha) =>
  withAlpha(Colors.black, alpha),
) as [string, string, string];

/** Keeps the clock readable over what scrolls behind it. */
const ClockShade: React.FC<{ page: string }> = ({ page }) => {
  const { top } = useSafeAreaInsets();
  const isScrolled = useAtomValue(scrolledPagesAtom).has(page);
  if (!isScrolled) return null;
  return (
    <Animated.View
      testID='clock-shade'
      entering={FadeIn.duration(HEADER_TITLE_FADE_MS)}
      exiting={FadeOut.duration(HEADER_TITLE_FADE_MS)}
      pointerEvents='none'
      style={[styles.shade, { height: top + HEADER_SHADE_TAIL }]}
    >
      <LinearGradient
        colors={SHADE}
        locations={[0, 0.6, 1]}
        style={StyleSheet.absoluteFill}
      />
    </Animated.View>
  );
};

/** A page under the header. */
const ClearHeaderPage: React.FC<PropsWithChildren<{ page: string }>> = ({
  page,
  children,
}) => {
  const setScrolled = useSetAtom(setPageScrolledAtom);
  useEffect(() => () => setScrolled(page, false), [page, setScrolled]);
  return (
    <ClearHeaderContext.Provider value={page}>
      {children}
      <ClockShade page={page} />
    </ClearHeaderContext.Provider>
  );
};

/** The `screenLayout` and the options of every stack with this header. */
export const clearHeaderStack =
  Platform.OS === "android" && !Platform.isTV
    ? {
        screenLayout: ({
          route,
          children,
        }: {
          route: { key: string };
          children: ReactNode;
        }) => <ClearHeaderPage page={route.key}>{children}</ClearHeaderPage>,
        screenOptions: {
          headerTransparent: true,
          headerShadowVisible: false,
          headerTitle: ({ children }: { children: string }) => (
            <ClearHeaderTitle>{children}</ClearHeaderTitle>
          ),
          headerLeft: ({ canGoBack }: { canGoBack?: boolean }) =>
            canGoBack ? <HeaderBackButton /> : null,
        },
      }
    : { screenLayout: undefined, screenOptions: {} };

const styles = StyleSheet.create({
  /** Back is to the right when the app reads from right to left. */
  mirrored: { transform: [{ scaleX: -1 }] },
  title: {
    color: Colors.foreground,
    fontSize: 22,
    lineHeight: HEADER_FILL.height,
  },
  shade: { position: "absolute", top: 0, left: 0, right: 0 },
});
