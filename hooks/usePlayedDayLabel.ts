import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { airDayOffset, localDayKey } from "@/utils/upcomingEpisodes";

/** The day something was last played: "Today", "Yesterday" or "24 Dec". */
export const usePlayedDayLabel = () => {
  const { t, i18n } = useTranslation();
  const locale = i18n?.language;

  return useCallback(
    (playedAt?: string | null): string | null => {
      const date = playedAt ? new Date(playedAt) : null;
      if (!date || Number.isNaN(date.getTime())) return null;
      const now = new Date();
      const offset = airDayOffset(localDayKey(date), now);
      if (offset === 0) return t("upcoming.today");
      if (offset === -1) return t("upcoming.yesterday");
      return date.toLocaleDateString(locale, {
        day: "numeric",
        month: "short",
        year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
      });
    },
    [t, locale],
  );
};
