import { useTranslation } from "react-i18next";
import { TouchableOpacity, View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import { useConfirmDelete } from "@/hooks/useConfirmDelete";
import { useDownload } from "@/providers/DownloadProvider";
import {
  cancelOfOthers,
  listOfOthers,
} from "@/providers/Downloads/door/processes";

/** How many titles wait for another account than the one signed in, with a way to delete them. */
export function OtherAccountDownloads() {
  const { t } = useTranslation();
  // Its changes render this again: the store tells nobody of its own.
  const { triggerRefresh } = useDownload();
  const confirmDelete = useConfirmDelete();
  const count = listOfOthers().length;
  if (count === 0) return null;

  const title = t("home.downloads.waiting_for_other_account", { count });
  const onDelete = () =>
    confirmDelete({
      title,
      onConfirm: () => {
        cancelOfOthers();
        triggerRefresh();
      },
    });

  return (
    <View className='mx-4 mb-4 flex-row items-center bg-surface rounded-2xl pl-4'>
      <Text className='flex-1 opacity-50'>{title}</Text>
      <TouchableOpacity
        accessibilityRole='button'
        className='p-4'
        onPress={onDelete}
      >
        <Text className='text-danger'>{t("home.downloads.delete")}</Text>
      </TouchableOpacity>
    </View>
  );
}
