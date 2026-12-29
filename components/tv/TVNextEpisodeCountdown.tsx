import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { BlurView } from "expo-blur";
import { type FC, memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  Animated as RNAnimated,
  StyleSheet,
  TVFocusGuideView,
  View,
  type ViewInstance,
} from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { episodeCode } from "@/utils/episodeLabel";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { scaleSize } from "@/utils/scaleSize";
import { useTVFocusAnimation } from "./hooks/useTVFocusAnimation";

export interface TVNextEpisodeCountdownProps {
  nextItem: BaseItemDto;
  api: Api | null;
  show: boolean;
  isPlaying: boolean;
  onFinish: () => void;
  /** Called when user presses the card to skip to next episode */
  onPlayNext?: () => void;
  /** Whether controls are visible - affects card position */
  controlsVisible?: boolean;
  /** Callback ref setter for focus guide destination pattern */
  refSetter?: (ref: ViewInstance | null) => void;
  /** Whether this component should receive initial focus */
  hasTVPreferredFocus?: boolean;
  /** Destination used when moving down from this card */
  playButtonRef?: ViewInstance | null;
}

// Position constants — kept in sync with TVSkipSegmentCard (the two are
// mutually exclusive). See TVSkipSegmentCard for the BOTTOM_WITH_CONTROLS
// rationale (220 sits just above the controls bar; 300 floated too high).
const BOTTOM_WITH_CONTROLS = scaleSize(220);
const BOTTOM_WITHOUT_CONTROLS = scaleSize(120);

export const TVNextEpisodeCountdown: FC<TVNextEpisodeCountdownProps> = memo(
  ({
    nextItem,
    api,
    show,
    isPlaying,
    onFinish,
    onPlayNext,
    controlsVisible = false,
    refSetter,
    hasTVPreferredFocus = true,
    playButtonRef: downDestination,
  }) => {
    const typography = useScaledTVTypography();
    const { t } = useTranslation();
    const progress = useSharedValue(0);
    const cancelled = useSharedValue(false);
    const onFinishRef = useRef(onFinish);
    const { focused, handleFocus, handleBlur, animatedStyle } =
      useTVFocusAnimation({
        scaleAmount: 1.05,
        duration: 120,
      });

    onFinishRef.current = onFinish;
    // The animation keeps the function it started with, and eight seconds are
    // long enough for a sheet to open: this one asks for the latest.
    const finish = useCallback(() => onFinishRef.current(), []);

    const imageUrl = getItemImageUrl(api, nextItem, "primary", {
      width: scaleSize(180),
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

    // Progress animation - pause/resume without resetting
    const prevShowRef = useRef(false);

    useEffect(() => {
      const justStartedShowing = show && !prevShowRef.current;
      prevShowRef.current = show;

      if (!show) {
        cancelAnimation(progress);
        progress.value = 0;
        return;
      }

      if (justStartedShowing) {
        progress.value = 0;
      }

      if (!isPlaying) {
        cancelAnimation(progress);
        return;
      }

      cancelled.value = false;

      // Resume from current position
      const remainingDuration = (1 - progress.value) * 8000;
      progress.value = withTiming(
        1,
        { duration: remainingDuration, easing: Easing.linear },
        (finished) => {
          if (finished && !cancelled.value) {
            runOnJS(finish)();
          }
        },
      );

      // Cancel animation on unmount to prevent onFinish from firing after exit
      return () => {
        cancelled.value = true;
        cancelAnimation(progress);
      };
    }, [show, isPlaying, progress, cancelled, finish]);

    const progressStyle = useAnimatedStyle(() => ({
      width: `${progress.value * 100}%`,
    }));

    const styles = useMemo(() => createStyles(typography), [typography]);

    if (!show) return null;

    // A play queue can line up a movie, which has neither a series nor an
    // episode number to show.
    const isEpisode = nextItem.Type === "Episode";

    return (
      <Animated.View
        style={[styles.container, containerAnimatedStyle]}
        pointerEvents='box-none'
      >
        <Pressable
          ref={refSetter}
          onPress={onPlayNext}
          onFocus={handleFocus}
          onBlur={handleBlur}
          hasTVPreferredFocus={hasTVPreferredFocus}
          focusable={true}
        >
          <RNAnimated.View
            style={[animatedStyle, focused && styles.focusedCard]}
          >
            <BlurView intensity={80} tint='dark' style={styles.blur}>
              <View style={styles.innerContainer}>
                {imageUrl && (
                  <Image
                    source={{ uri: imageUrl }}
                    style={styles.thumbnail}
                    contentFit='cover'
                  />
                )}

                <View style={styles.content}>
                  <Text style={styles.label}>
                    {t(isEpisode ? "player.next_episode" : "player.up_next")}
                  </Text>

                  <Text style={styles.seriesName} numberOfLines={1}>
                    {isEpisode ? nextItem.SeriesName : nextItem.Name}
                  </Text>

                  {isEpisode && (
                    <Text style={styles.episodeInfo} numberOfLines={1}>
                      {[episodeCode(nextItem), nextItem.Name]
                        .filter(Boolean)
                        .join(" - ")}
                    </Text>
                  )}

                  <View style={styles.progressContainer}>
                    <Animated.View
                      style={[styles.progressBar, progressStyle]}
                    />
                  </View>
                </View>
              </View>
            </BlurView>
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

const createStyles = (typography: ReturnType<typeof useScaledTVTypography>) =>
  StyleSheet.create({
    container: {
      position: "absolute",
      right: scaleSize(80),
      zIndex: 100,
    },
    focusedCard: {
      shadowColor: "#fff",
      shadowOffset: { width: 0, height: 0 },
      shadowOpacity: 0.6,
      shadowRadius: scaleSize(16),
    },
    blur: {
      borderRadius: scaleSize(16),
      overflow: "hidden",
    },
    innerContainer: {
      flexDirection: "row",
      alignItems: "stretch",
    },
    thumbnail: {
      width: scaleSize(180),
      backgroundColor: "rgba(0,0,0,0.3)",
    },
    content: {
      padding: scaleSize(16),
      justifyContent: "center",
      width: scaleSize(280),
    },
    label: {
      fontSize: typography.callout,
      color: "rgba(255,255,255,0.5)",
      textTransform: "uppercase",
      letterSpacing: 1,
      marginBottom: scaleSize(4),
    },
    seriesName: {
      fontSize: typography.callout,
      color: "rgba(255,255,255,0.7)",
      marginBottom: scaleSize(2),
    },
    episodeInfo: {
      fontSize: typography.body,
      color: "#fff",
      fontWeight: "600",
      marginBottom: scaleSize(12),
    },
    progressContainer: {
      height: scaleSize(4),
      backgroundColor: "rgba(255,255,255,0.2)",
      borderRadius: scaleSize(2),
      overflow: "hidden",
    },
    progressBar: {
      height: "100%",
      backgroundColor: "#fff",
      borderRadius: scaleSize(2),
    },
    returnFocusGuide: {
      height: 1,
      width: "100%",
    },
  });
