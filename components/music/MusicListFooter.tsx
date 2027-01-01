import type React from "react";
import { useTranslation } from "react-i18next";
import { TouchableOpacity, View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";

interface Props {
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => void;
}

/**
 * Under a music list that loads page by page. Without the error, a list whose
 * next page failed would look complete.
 */
export const MusicListFooter: React.FC<Props> = ({
  isFetchingNextPage,
  isFetchNextPageError,
  fetchNextPage,
}) => {
  const { t } = useTranslation();

  // First: the error stays set while its page is asked for again.
  if (isFetchingNextPage) {
    return (
      <View className='py-4'>
        <Loader />
      </View>
    );
  }
  if (!isFetchNextPageError) return null;

  return (
    <View className='items-center px-6 py-4'>
      <Text className='text-neutral-500 text-center mb-3'>
        {t("common.something_went_wrong")}
      </Text>
      <TouchableOpacity
        onPress={() => fetchNextPage()}
        accessibilityRole='button'
        className='bg-purple-600 px-6 py-3 rounded-full'
      >
        <Text className='text-white font-semibold'>{t("home.retry")}</Text>
      </TouchableOpacity>
    </View>
  );
};
