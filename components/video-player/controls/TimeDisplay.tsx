import type { FC } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import { formatTimeString } from "@/utils/time";
import { useFinishTime } from "./hooks/useFinishTime";

interface TimeDisplayProps {
  currentTime: number;
  remainingTime: number;
  /** True while the row can be seen: the clock stops while it is hidden. */
  enabled: boolean;
}

/**
 * Displays current time and remaining time.
 * MPV player uses milliseconds for time values.
 */
export const TimeDisplay: FC<TimeDisplayProps> = ({
  currentTime,
  remainingTime,
  enabled,
}) => {
  const { t } = useTranslation();

  const finishTime = useFinishTime(remainingTime, enabled);

  return (
    <View className='flex flex-row items-center justify-between mt-2'>
      <Text className='text-[12px] text-neutral-400'>
        {formatTimeString(currentTime, "ms")}
      </Text>
      <View className='flex flex-col items-end'>
        <Text className='text-[12px] text-neutral-400'>
          -{formatTimeString(remainingTime, "ms")}
        </Text>
        <Text className='text-[10px] text-neutral-500 opacity-70'>
          {t("player.ends_at", { time: finishTime })}
        </Text>
      </View>
    </View>
  );
};
