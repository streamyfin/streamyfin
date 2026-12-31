import { Ionicons } from "@expo/vector-icons";
import type { FC } from "react";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  Animated as RNAnimated,
  StyleSheet,
  TVFocusGuideView,
  type ViewInstance,
} from "react-native";
import Animated from "react-native-reanimated";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";
import { SEGMENT_SKIP_KEY, type SegmentTypeName } from "@/utils/segments";
import { useTVFocusAnimation } from "./hooks/useTVFocusAnimation";
import {
  type TVPlayerCardPlacement,
  useTVPlayerCardPlacement,
} from "./hooks/useTVPlayerCardPlacement";

export type TVSkipSegmentType =
  "intro" | "credits" | "outro" | "recap" | "commercial" | "preview";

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

export interface TVSkipSegmentCardProps extends TVPlayerCardPlacement {
  onPress: () => void;
  type: TVSkipSegmentType;
  /** Callback ref setter for focus guide destination pattern */
  refSetter?: (ref: ViewInstance | null) => void;
  /** Whether this component should receive initial focus */
  hasTVPreferredFocus?: boolean;
  /** Told as the card gains and loses the focus. It cannot tell of its own unmount. */
  onFocusChange?: (focused: boolean) => void;
  /** Destination used when moving down from this card */
  playButtonRef?: ViewInstance | null;
}

export const TVSkipSegmentCard: FC<TVSkipSegmentCardProps> = memo(
  ({
    onPress,
    type,
    controlsVisible,
    buttonsTop,
    buttonsRight,
    refSetter,
    hasTVPreferredFocus = true,
    onFocusChange,
    playButtonRef: downDestination,
  }) => {
    const typography = useScaledTVTypography();
    const { t } = useTranslation();
    const { focused, handleFocus, handleBlur, animatedStyle } =
      useTVFocusAnimation({
        scaleAmount: 1.1,
        duration: 120,
        onFocus: () => onFocusChange?.(true),
        onBlur: () => onFocusChange?.(false),
      });

    const placementStyle = useTVPlayerCardPlacement({
      controlsVisible,
      buttonsTop,
      buttonsRight,
    });

    const labelText = t(SEGMENT_SKIP_KEY[SEGMENT_NAME_BY_CARD_TYPE[type]]);

    return (
      <Animated.View
        style={[styles.container, placementStyle]}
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
                backgroundColor: focused
                  ? "rgba(255,255,255,0.3)"
                  : "rgba(255,255,255,0.1)",
                borderColor: focused
                  ? "rgba(255,255,255,0.8)"
                  : "rgba(255,255,255,0.2)",
              },
            ]}
          >
            <Ionicons name='play-forward' size={scaleSize(20)} color='#fff' />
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
    // Grows away from the control buttons and the end of their row.
    transformOrigin: "right bottom",
  },
  label: {
    color: "#fff",
    fontWeight: "600",
  },
  returnFocusGuide: {
    height: 1,
    width: "100%",
  },
});
