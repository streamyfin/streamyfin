import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Text } from "@/components/common/Text";
import { useClearHeader } from "@/hooks/useClearHeader";

export default function LiveTvRecordingsPage() {
  const { t } = useTranslation();
  // The tabs share a header: it shows the title again after a scrolled one.
  useClearHeader();
  return (
    <View className='flex items-center justify-center h-full -mt-12'>
      <Text>{t("live_tv.coming_soon")}</Text>
    </View>
  );
}
