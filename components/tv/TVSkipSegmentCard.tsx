import { Ionicons } from "@expo/vector-icons";
import type { FC } from "react";
import { memo, useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  Animated as RNAnimated,
  StyleSheet,
  TVFocusGuideView,
  type ViewInstance,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";
import { SEGMENT_SKIP_KEY, type SegmentTypeName } from "@/utils/segments";
import { useTVFocusAnimation } from "./hooks/useTVFocusAnimation";

export type TVSkipSegmentType =
  | "intro"
  | "credits"
  | "outro"
  | "recap"
  | "commercial"
  | "preview";

// `credits` is the historical name for Jellyfin's `Outro` type; both resolve to
// the same display name so the card never disagrees with the other players.
const SEGMENT_NAME_BY_CARD_TYPE: Record<TVSkipSegmentType, SegmentTypeName> = {
  intro: "Intro",
  credits: "Outro",
  outro: "Outro",
  recap: "Recap",
  commercial: "Commercial",
  preview: "Preview",
};

export interface TVSkipSegmentCardProps {
  show: boolean;
  onPress: () => void;
  type: TVSkipSegmentType;
  /** Whether controls are visible - affects card position */
  controlsVisible?: boolean;
  /** Callback ref setter for focus guide destination pattern */
  refSetter?: (ref: ViewInstance | null) => void;
  /** Whether this component should receive initial focus */
  hasTVPreferredFocus?: boolean;
  /** Destination used when moving down from this card */
  playButtonRef?: ViewInstance | null;
}

// Position constants — kept in sync with TVNextEpisodeCountdown (the two
// are mutually exclusive). Scaled to the screen so 4K TVs don't get a
// card that floats far above the controls.
//
// BOTTOM_WITH_CONTROLS is tuned to sit just above the bottom controls bar
// (metadata + seekbar + buttons ≈ 200px on 1080p). Previously 300, which
// left the card hovering ~100px above the controls.
const BOTTOM_WITH_CONTROLS = scaleSize(220);
const BOTTOM_WITHOUT_CONTROLS = scaleSize(120);

export const TVSkipSegmentCard: FC<TVSkipSegmentCardProps> = memo(
  ({
    show,
    onPress,
    type,
    controlsVisible = false,
    refSetter,
    hasTVPreferredFocus = true,
    playButtonRef: downDestination,
  }) => {
    const typography = useScaledTVTypography();
    const { t } = useTranslation();
    const { focused, handleFocus, handleBlur, animatedStyle } =
      useTVFocusAnimation({
        scaleAmount: 1.1,
        duration: 120,
      });

    // Animated position based on controls visibility
    const bottomPosition = useSharedValue(
      controlsVisible ? BOTTOM_WITH_CONTROLS : BOTTOM_WITHOUT_CONTROLS,
    );

    useEffect(() => {
      const target = controlsVisible
        ? BOTTOM_WITH_CONTROLS
        : BOTTOM_WITHOUT_CONTROLS;
      bottomPosition.value = withTiming(target, {
        duration: 300,
        easing: Easing.out(Easing.quad),
      });
    }, [controlsVisible, bottomPosition]);

    const containerAnimatedStyle = useAnimatedStyle(() => ({
      bottom: bottomPosition.value,
    }));

    const labelText = t(SEGMENT_SKIP_KEY[SEGMENT_NAME_BY_CARD_TYPE[type]]);

    if (!show) return null;

    return (
      <Animated.View
        style={[styles.container, containerAnimatedStyle]}
        pointerEvents='box-none'
      >
        <Pressable
          ref={refSetter}
          onPress={onPress}
          onFocus={handleFocus}
          onBlur={handleBlur}
          hasTVPreferredFocus={hasTVPreferredFocus}
        >
          <RNAnimated.View
            style={[
              styles.button,
              animatedStyle,
              {
                backgroundColor: focused ? Colors.white30 : Colors.white10,
                borderColor: focused ? Colors.white80 : Colors.white20,
              },
            ]}
          >
            <Ionicons
              name='play-forward'
              size={scaleSize(20)}
              color={Colors.foreground}
            />
            <Text style={[styles.label, { fontSize: typography.callout }]}>
              {labelText}
            </Text>
          </RNAnimated.View>
        </Pressable>
        {downDestination && (
          <TVFocusGuideView
            destinations={[downDestination]}
            style={styles.returnFocusGuide}
          />
        )}
      </Animated.View>
    );
  },
);

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    right: scaleSize(80),
    zIndex: 100,
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: scaleSize(10),
    paddingHorizontal: scaleSize(18),
    borderRadius: scaleSize(12),
    borderWidth: scaleSize(2),
    gap: scaleSize(8),
  },
  label: {
    color: Colors.foreground,
    fontWeight: "600",
  },
  returnFocusGuide: {
    height: 1,
    width: "100%",
  },
});
