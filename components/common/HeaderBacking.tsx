import { BlurTargetView, BlurView } from "expo-blur";
import {
  type ComponentRef,
  type PropsWithChildren,
  type RefObject,
  useMemo,
  useRef,
} from "react";
import { useTranslation } from "react-i18next";
import { I18nManager, Platform, StyleSheet, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { HeaderButton } from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { HEADER_BACKING } from "@/constants/TintedPage";
import useRouter from "@/hooks/useAppRouter";

/** Android's header has no glass of its own, and a TV has no header. */
const hasBacking = () => Platform.OS === "android" && !Platform.isTV;

/**
 * What a page and its header share. The header is not drawn inside the page:
 * its options carry this to it.
 */
export interface HeaderBackingState {
  /** The page, for the header to blur. */
  target: RefObject<ComponentRef<typeof View> | null>;
  /** 1 over the picture, 0 once the header is black. */
  opacity: SharedValue<number>;
}

export const useHeaderBacking = (): HeaderBackingState => {
  const target = useRef<ComponentRef<typeof View>>(null);
  const opacity = useSharedValue(1);
  return useMemo(() => ({ target, opacity }), [opacity]);
};

/** The page behind the header. Only there is it wrapped: iOS looks for the scroll view itself. */
export const HeaderBackingTarget: React.FC<
  PropsWithChildren<{ backing?: HeaderBackingState }>
> = ({ backing, children }) =>
  hasBacking() && backing ? (
    <BlurTargetView ref={backing.target} style={styles.target}>
      {children}
    </BlurTargetView>
  ) : (
    children
  );

/**
 * A blurred dark pill behind header buttons that lie over a picture, on
 * Android. Before Android 12 it is dark without the blur.
 */
export const HeaderBacking: React.FC<
  PropsWithChildren<{ backing?: HeaderBackingState }>
> = ({ backing, children }) =>
  hasBacking() && backing ? (
    <Pill backing={backing}>{children}</Pill>
  ) : (
    children
  );

const Pill: React.FC<PropsWithChildren<{ backing: HeaderBackingState }>> = ({
  backing: { target, opacity },
  children,
}) => {
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <View style={styles.pill}>
      <Animated.View
        testID='header-backing'
        pointerEvents='none'
        style={[StyleSheet.absoluteFill, styles.back, fade]}
      >
        <BlurView
          blurTarget={target}
          blurMethod='dimezisBlurViewSdk31Plus'
          intensity={HEADER_BACKING.blurIntensity}
          tint='dark'
          style={StyleSheet.absoluteFill}
        />
        <View style={[StyleSheet.absoluteFill, styles.shade]} />
      </Animated.View>
      {children}
    </View>
  );
};

/**
 * Back, for a header over a picture on Android. The system's own arrow can't
 * have anything behind it, and is not at the height of the other buttons.
 */
export const HeaderBackButton: React.FC<{ backing?: HeaderBackingState }> = ({
  backing,
}) => {
  const router = useRouter();
  const { t } = useTranslation();
  const arrow = (
    <HeaderButton
      accessibilityRole='button'
      accessibilityLabel={t("common.back")}
      onPress={() => router.back()}
    >
      <View style={I18nManager.isRTL && styles.mirrored}>
        <HeaderIcon name='backArrow' />
      </View>
    </HeaderButton>
  );
  // The same box while the page loads, or the arrow moves once it is there.
  return backing ? (
    <HeaderBacking backing={backing}>{arrow}</HeaderBacking>
  ) : (
    <View style={styles.pill}>{arrow}</View>
  );
};

const styles = StyleSheet.create({
  target: { flex: 1 },
  pill: {
    height: HEADER_BACKING.height,
    minWidth: HEADER_BACKING.height,
    paddingHorizontal: HEADER_BACKING.padding,
    alignItems: "center",
    justifyContent: "center",
  },
  /** Back is to the right when the app reads from right to left. */
  mirrored: { transform: [{ scaleX: -1 }] },
  back: { borderRadius: HEADER_BACKING.height / 2, overflow: "hidden" },
  shade: { backgroundColor: HEADER_BACKING.shade },
});
