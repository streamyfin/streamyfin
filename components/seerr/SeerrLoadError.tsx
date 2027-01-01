import type React from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native-css/components";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";

interface Props {
  /** What could not be loaded, already translated. */
  message: string;
  onRetry: () => void;
}

/** Shown in place of what Seerr did not give, with a way to ask again. */
export const SeerrLoadError: React.FC<Props> = ({ message, onRetry }) => {
  const { t } = useTranslation();

  return (
    <View className='mt-4' style={{ gap: 12 }}>
      <Text className='text-neutral-400'>{message}</Text>
      <Button color='purple' onPress={onRetry}>
        {t("home.retry")}
      </Button>
    </View>
  );
};
