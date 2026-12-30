import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { View } from "react-native-css/components";
import { toast } from "sonner-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useConfirmDelete } from "@/hooks/useConfirmDelete";
import { useHaptic } from "@/hooks/useHaptic";
import { getAudioStorageSize } from "@/providers/AudioStorage";
import { useDownload } from "@/providers/DownloadProvider";
import { clearImageCache } from "@/utils/imageCache";
import { ActionRow } from "./rows/ActionRow";

/** The space the app and the rest of the device take, as a bar. */
export const StorageUsage = () => {
  const { appSizeUsage } = useDownload();
  const { t } = useTranslation();

  const { data: size } = useQuery({
    queryKey: ["appSize"],
    queryFn: async () => {
      const app = await appSizeUsage();

      return {
        // The downloads count the videos; the music player keeps its own.
        appSize: app.appSize + getAudioStorageSize(),
        total: app.total,
        remaining: app.remaining,
        used: (app.total - app.remaining) / app.total,
      };
    },
    // Keep the bar moving while a download is writing to disk.
    refetchInterval: 10 * 1000,
  });

  const calculatePercentage = (value: number, total: number) => {
    return ((value / total) * 100).toFixed(2);
  };

  return (
    <View testID='setting-row-storage-usage' className='p-4'>
      <View className='flex flex-col gap-y-1'>
        <View className='flex flex-row items-center justify-between'>
          <Text className='text-foreground'>
            {t("home.settings.storage.storage_title")}
          </Text>
          {size && (
            <Text className='text-foreground-muted'>
              {t("home.settings.storage.size_used", {
                used: Number(size.total - size.remaining).bytesToReadable(),
                total: size.total?.bytesToReadable(),
              })}
            </Text>
          )}
        </View>
        <View
          testID='storage-bar'
          className='h-3 w-full bg-white/10 rounded-md overflow-hidden flex flex-row'
        >
          {size && (
            <>
              <View
                style={{
                  width: `${(size.appSize / size.total) * 100}%`,
                  backgroundColor: Colors.primary,
                }}
              />
              <View
                style={{
                  width: `${((size.total - size.remaining - size.appSize) / size.total) * 100}%`,
                  backgroundColor: Colors.white80,
                }}
              />
            </>
          )}
        </View>
        <View className='flex flex-row'>
          {size && (
            <View className='flex flex-row gap-x-2 ml-2'>
              <View className='flex flex-row items-center'>
                <View className='w-3 h-3 rounded-full bg-primary mr-1' />
                <Text className='text-foreground text-xs'>
                  {t("home.settings.storage.app_usage", {
                    usedSpace: calculatePercentage(size.appSize, size.total),
                  })}
                </Text>
              </View>
              <View className='flex flex-row items-center'>
                <View className='w-3 h-3 rounded-full bg-white/80 mr-1' />
                <Text className='text-foreground text-xs'>
                  {t("home.settings.storage.device_usage", {
                    availableSpace: calculatePercentage(
                      size.total - size.remaining - size.appSize,
                      size.total,
                    ),
                  })}
                </Text>
              </View>
            </View>
          )}
        </View>
      </View>
    </View>
  );
};

/** Every downloaded file, after the user confirms. */
export const DeleteDownloadedFiles = () => {
  const { deleteAllFiles } = useDownload();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const confirmDelete = useConfirmDelete();
  const successHapticFeedback = useHaptic("success");
  const errorHapticFeedback = useHaptic("error");

  const onDeleteClicked = () => {
    confirmDelete({
      title: t("home.settings.storage.delete_all_downloaded_files_confirm"),
      message: t(
        "home.settings.storage.delete_all_downloaded_files_confirm_desc",
      ),
      onConfirm: async () => {
        try {
          await deleteAllFiles();
          successHapticFeedback();
        } catch (_e) {
          errorHapticFeedback();
          toast.error(t("home.settings.toasts.error_deleting_files"));
        } finally {
          // Reflect the freed space immediately instead of waiting for
          // the next poll.
          queryClient.invalidateQueries({ queryKey: ["appSize"] });
        }
      },
    });
  };

  return (
    <ActionRow
      id='downloaded-files'
      title={t("home.settings.storage.delete_all_downloaded_files")}
      destructive
      onPress={onDeleteClicked}
    />
  );
};

/** The images and the colors taken from them, which load again: nothing to confirm. */
export const ClearImageCache = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const successHapticFeedback = useHaptic("success");
  const errorHapticFeedback = useHaptic("error");

  const onPress = async () => {
    try {
      await clearImageCache();
      successHapticFeedback();
      toast.success(t("home.settings.storage.cache_cleared"));
    } catch (_e) {
      errorHapticFeedback();
      toast.error(t("home.settings.storage.clear_all_cache_error_desc"));
    } finally {
      queryClient.invalidateQueries({ queryKey: ["appSize"] });
    }
  };

  return (
    <ActionRow
      id='image-cache'
      title={t("home.settings.storage.clear_cache")}
      description={t("home.settings.storage.clear_cache_description")}
      onPress={onPress}
    />
  );
};
