import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useSettings } from "@/utils/atoms/settings";
import { formatDuration } from "@/utils/time";

/**
 * Where a Play press starts an item. One with progress asks whether to resume or restart, unless the user turned the
 * question off, and then resumes at once. Cancel starts nothing.
 */
export const useStartPosition = () => {
  const { t } = useTranslation();
  const { settings } = useSettings();

  return useCallback(
    (
      positionTicks: number | null | undefined,
      start: (positionTicks: number) => void,
    ) => {
      const progressTicks = positionTicks ?? 0;
      if (progressTicks <= 0) {
        start(0);
        return;
      }
      if (!settings.showResumeDialog) {
        start(progressTicks);
        return;
      }
      Alert.alert(
        t("item_card.resume_playback"),
        t("item_card.resume_playback_description"),
        [
          {
            text: t("common.cancel"),
            style: "cancel",
          },
          {
            text: t("item_card.play_from_start"),
            onPress: () => start(0),
          },
          {
            text: t("item_card.continue_from", {
              time: formatDuration(progressTicks),
            }),
            onPress: () => start(progressTicks),
            isPreferred: true,
          },
        ],
      );
    },
    [t, settings.showResumeDialog],
  );
};
