import { memo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { formatTimeString } from "@/utils/time";
import { useVideoTime } from "./hooks/useVideoTime";

interface TVTimeDisplayProps {
  /** Progress value in milliseconds */
  progress: SharedValue<number>;
  /** Maximum value in milliseconds */
  max: SharedValue<number>;
  /** Whether the user is currently scrubbing */
  isSeeking: SharedValue<boolean>;
  /**
   * True while the row can be seen. Each time update re-renders, so updates
   * stop entirely while the row is hidden.
   */
  enabled: boolean;
  /** Live TV shows the position only — there is no "remaining" or "ends at". */
  isLiveTV: boolean;
}

/**
 * Position / remaining / "ends at" row shown under the TV seek bars. It owns
 * its time feed so the per-second updates re-render this leaf instead of the
 * whole controls tree.
 */
export const TVTimeDisplay = memo(
  ({ progress, max, isSeeking, enabled, isLiveTV }: TVTimeDisplayProps) => {
    const typography = useScaledTVTypography();
    const { t } = useTranslation();
    const { currentTime, remainingTime } = useVideoTime({
      progress,
      max,
      isSeeking,
      enabled,
    });

    const getFinishTime = () => {
      const finishTime = new Date(Date.now() + remainingTime);
      return finishTime.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    };

    return (
      <View style={styles.timeContainer}>
        <Text style={[styles.timeText, { fontSize: typography.body }]}>
          {formatTimeString(currentTime, "ms")}
        </Text>
        {!isLiveTV && (
          <View style={styles.timeRight}>
            <Text style={[styles.timeText, { fontSize: typography.body }]}>
              -{formatTimeString(remainingTime, "ms")}
            </Text>
            <Text style={[styles.endsAtText, { fontSize: typography.callout }]}>
              {t("player.ends_at", { time: getFinishTime() })}
            </Text>
          </View>
        )}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  timeContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 12,
  },
  timeText: {
    color: "rgba(255,255,255,0.7)",
  },
  timeRight: {
    flexDirection: "column",
    alignItems: "flex-end",
  },
  endsAtText: {
    color: "rgba(255,255,255,0.5)",
    marginTop: 2,
  },
});
