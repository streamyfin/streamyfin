import type React from "react";
import { useTranslation } from "react-i18next";
import { TouchableOpacity, View } from "react-native-css/components";
import { Text } from "@/components/common/Text";

interface Props {
  onRetry: () => void;
}

/**
 * Shown in place of a list whose first page could not be loaded, which would
 * otherwise read as empty. Show it when there is no data and nothing is
 * loading, rather than on `isError`: offline, React Query pauses its retries
 * instead of failing.
 */
export const LoadError: React.FC<Props> = ({ onRetry }) => {
  const { t } = useTranslation();

  return (
    <View className='flex-1 justify-center items-center bg-black px-6 py-6'>
      <Text className='text-foreground-muted text-center mb-4'>
        {t("common.something_went_wrong")}
      </Text>
      <TouchableOpacity
        onPress={onRetry}
        accessibilityRole='button'
        className='bg-primary px-6 py-3 rounded-full'
      >
        <Text className='text-white font-semibold'>{t("home.retry")}</Text>
      </TouchableOpacity>
    </View>
  );
};
