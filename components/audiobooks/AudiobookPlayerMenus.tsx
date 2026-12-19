import { MaterialCommunityIcons } from "@expo/vector-icons";
import type React from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Text } from "@/components/common/Text";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import {
  AUDIOBOOK_PLAYBACK_RATES,
  AUDIOBOOK_SLEEP_TIMER_MINUTES,
} from "@/constants/Audiobooks";
import { formatClock, formatRate } from "@/utils/audiobooks/format";
import {
  SLEEP_TIMER_OFF,
  type SleepTimer,
  sleepTimerForMinutes,
} from "@/utils/audiobooks/sleepTimer";

/** The book player's speed menu. */
export const AudiobookSpeedMenu: React.FC<{
  rate: number;
  onSelect: (rate: number) => void;
  /**
   * The speeds the output can play; all of them when left out. Null for an
   * output that plays one speed only (a TV that does not set it): no menu.
   */
  range?: { min: number; max: number } | null;
}> = ({ rate, onSelect, range }) => {
  const { t } = useTranslation();
  const groups = useMemo(
    () => [
      {
        options: AUDIOBOOK_PLAYBACK_RATES.filter(
          (value) => !range || (value >= range.min && value <= range.max),
        ).map((value) => ({
          type: "radio" as const,
          label: formatRate(value),
          value: String(value),
          selected: value === rate,
          onPress: () => onSelect(value),
        })),
      },
    ],
    [rate, onSelect, range],
  );

  if (range === null) return null;

  return (
    <PlatformDropdown
      title={t("playback_speed.title")}
      groups={groups}
      accessibilityLabel={t("playback_speed.title")}
      accessibilityValue={formatRate(rate)}
      trigger={
        <View className='items-center px-2 py-1'>
          <Text className='text-white text-base font-semibold'>
            {formatRate(rate)}
          </Text>
          <Text className='text-neutral-500 text-[11px]'>
            {t("playback_speed.speed")}
          </Text>
        </View>
      }
    />
  );
};

/**
 * The sleep timer menu; `accent` marks a timer that runs. A book stops at the
 * end of its chapter, music at the end of its track (`endOf`): the "chapter"
 * mode stands for either.
 */
export const AudiobookSleepMenu: React.FC<{
  timer: SleepTimer;
  onSelect: (timer: SleepTimer) => void;
  accent: string;
  endOf?: "chapter" | "track";
}> = ({ timer, onSelect, accent, endOf = "chapter" }) => {
  const { t } = useTranslation();
  const endLabel =
    endOf === "track"
      ? t("audiobooks.sleep.end_of_track")
      : t("audiobooks.sleep.end_of_chapter");
  const endShort =
    endOf === "track"
      ? t("audiobooks.sleep.track_short")
      : t("audiobooks.sleep.chapter_short");
  const groups = useMemo(
    () => [
      {
        options: [
          {
            type: "radio" as const,
            label: t("audiobooks.sleep.off"),
            value: "off",
            selected: timer.mode === "off",
            onPress: () => onSelect(SLEEP_TIMER_OFF),
          },
          ...AUDIOBOOK_SLEEP_TIMER_MINUTES.map((minutes) => ({
            type: "radio" as const,
            label: t("audiobooks.sleep.minutes", { count: minutes }),
            value: String(minutes),
            selected:
              timer.mode === "duration" && timer.totalMs === minutes * 60_000,
            onPress: () => onSelect(sleepTimerForMinutes(minutes)),
          })),
          {
            type: "radio" as const,
            label: endLabel,
            value: "chapter",
            selected: timer.mode === "chapter",
            onPress: () => onSelect({ mode: "chapter" }),
          },
        ],
      },
    ],
    [timer, onSelect, t, endLabel],
  );

  const label =
    timer.mode === "duration"
      ? formatClock(timer.remainingMs / 1000)
      : timer.mode === "chapter"
        ? endShort
        : t("audiobooks.sleep.title");

  // Read out in full: the short label is "Sleep" when the timer is off.
  const value =
    timer.mode === "duration"
      ? label
      : timer.mode === "chapter"
        ? endLabel
        : t("audiobooks.sleep.off");

  return (
    <PlatformDropdown
      title={t("audiobooks.sleep.title")}
      groups={groups}
      accessibilityLabel={t("player.sleep_timer")}
      accessibilityValue={value}
      trigger={
        <View className='items-center px-2 py-1'>
          <MaterialCommunityIcons
            name={timer.mode === "off" ? "power-sleep" : "sleep"}
            size={22}
            color={timer.mode === "off" ? "white" : accent}
          />
          <Text
            className='text-[11px]'
            style={{ color: timer.mode === "off" ? "#737373" : accent }}
          >
            {label}
          </Text>
        </View>
      }
    />
  );
};
