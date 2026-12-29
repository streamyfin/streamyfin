import { useTranslation } from "react-i18next";
import { View } from "react-native-css/components";
import { Text } from "@/components/common/Text";

export default function LiveTvRecordingsPage() {
  const { t } = useTranslation();
  return (
    <View className='flex items-center justify-center h-full -mt-12'>
      <Text>{t("live_tv.coming_soon")}</Text>
    </View>
  );
}
