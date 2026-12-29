import type React from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native-css/components";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";

interface Props {
  onRetry: () => void;
}

/**
 * Shown in place of a title's action row when Seerr gave no details. Without
 * them nothing can be played or requested, and the row would just be missing.
 */
export const SeerrDetailsError: React.FC<Props> = ({ onRetry }) => {
  const { t } = useTranslation();

  return (
    <View className='mt-4' style={{ gap: 12 }}>
      <Text className='text-neutral-400'>{t("seerr.details_unavailable")}</Text>
      <Button color='purple' onPress={onRetry}>
        {t("home.retry")}
      </Button>
    </View>
  );
};
