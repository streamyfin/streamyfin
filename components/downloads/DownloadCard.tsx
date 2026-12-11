import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  TouchableOpacity,
  type TouchableOpacityProps,
  View,
} from "react-native";
import { toast } from "sonner-native";
import { Text } from "@/components/common/Text";
import useRouter from "@/hooks/useAppRouter";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { useDownload } from "@/providers/DownloadProvider";
import { calculateSmoothedETA } from "@/providers/Downloads/hooks/useDownloadSpeedCalculator";
import { useDownloadStalled } from "@/providers/Downloads/hooks/useDownloadStalled";
import { JobStatus } from "@/providers/Downloads/types";
import { estimateTranscodeSize } from "@/utils/downloadSize";
import { storage } from "@/utils/mmkv";
import { formatTimeString } from "@/utils/time";

const bytesToMB = (bytes: number) => {
  return bytes / 1024 / 1024;
};

const formatBytes = (bytes: number): string => {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
};

interface DownloadCardProps extends TouchableOpacityProps {
  process: JobStatus;
}

/**
 * The pause/resume button, memoized on its stable props. Cards re-render on every progress
 * tick (500ms while downloading) and consume a context whose value changes with them; the
 * button's own inputs do not, so this subtree -- icon, labels, handlers -- bails out of
 * those renders instead of rebuilding per tick per card.
 */
const PauseResumeButton = memo(function PauseResumeButton({
  processId,
  isPaused,
  onPause,
  onResume,
}: {
  processId: string;
  isPaused: boolean;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity
      onPress={() => (isPaused ? onResume(processId) : onPause(processId))}
      accessibilityRole='button'
      accessibilityLabel={t(
        isPaused
          ? "home.downloads.resume_download"
          : "home.downloads.pause_download",
      )}
      className='p-2 bg-neutral-800 rounded-full'
    >
      <Ionicons name={isPaused ? "play" : "pause"} size={20} color='white' />
    </TouchableOpacity>
  );
});

export const DownloadCard = ({ process, ...props }: DownloadCardProps) => {
  const { t } = useTranslation();
  const { cancelDownload, pauseDownload, resumeDownload } = useDownload();
  const router = useRouter();
  const queryClient = useNetworkAwareQueryClient();
  const isStalled = useDownloadStalled(process);

  const handleDelete = async (id: string) => {
    try {
      await cancelDownload(id);
      // cancelDownload already shows a toast, so don't show another one
      queryClient.invalidateQueries({ queryKey: ["downloads"] });
    } catch (error) {
      console.error("Error deleting download:", error);
      toast.error(t("home.downloads.toasts.could_not_delete_download"));
    }
  };

  const isPaused = process?.status === "paused";

  const eta = useMemo(() => {
    if (isPaused) return null;
    if (!process?.estimatedTotalSizeBytes || !process?.bytesDownloaded) {
      return null;
    }

    const secondsRemaining = calculateSmoothedETA(
      process.id,
      process.bytesDownloaded,
      process.estimatedTotalSizeBytes,
    );

    if (!secondsRemaining || secondsRemaining <= 0) {
      return null;
    }

    return formatTimeString(secondsRemaining, "s");
  }, [
    isPaused,
    process?.id,
    process?.bytesDownloaded,
    process?.estimatedTotalSizeBytes,
  ]);

  const estimatedSize = useMemo(() => {
    if (process?.estimatedTotalSizeBytes)
      return process.estimatedTotalSizeBytes;

    return estimateTranscodeSize(
      process?.maxBitrate?.value,
      process?.mediaSource?.Bitrate,
      process?.item?.RunTimeTicks,
    );
  }, [
    process?.maxBitrate?.value,
    process?.mediaSource?.Bitrate,
    process?.item?.RunTimeTicks,
    process?.estimatedTotalSizeBytes,
  ]);

  const isTranscoding = process?.isTranscoding || false;

  const downloadedAmount = useMemo(() => {
    if (!process?.bytesDownloaded) return null;
    return formatBytes(process.bytesDownloaded);
  }, [process?.bytesDownloaded]);

  const base64Image = useMemo(() => {
    try {
      const itemId = process?.item?.Id;
      if (!itemId) return undefined;
      return storage.getString(itemId);
    } catch {
      return undefined;
    }
  }, [process?.item?.Id]);

  // Sanitize progress to ensure it's within valid bounds
  const sanitizedProgress = useMemo(() => {
    if (
      typeof process?.progress !== "number" ||
      Number.isNaN(process.progress)
    ) {
      return 0;
    }
    return Math.max(0, Math.min(100, process.progress));
  }, [process?.progress]);

  // Return null after all hooks have been called
  if (!process?.item?.Id) {
    return null;
  }

  const activeSpeed =
    !isStalled && (process.speed ?? 0) > 0 ? process.speed : undefined;
  const activeEta = !isStalled ? eta : null;

  return (
    <TouchableOpacity
      onPress={() => router.push(`/(auth)/items/page?id=${process.item.Id}`)}
      className='relative bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden'
      {...props}
    >
      {(process.status === "downloading" || isPaused) && (
        <View
          className={`${isPaused ? "bg-neutral-500" : "bg-purple-600"} h-1 absolute bottom-0 left-0 ${isTranscoding && !isPaused ? "animate-pulse" : ""}`}
          style={{
            width:
              sanitizedProgress > 0
                ? `${Math.max(5, sanitizedProgress)}%`
                : "5%",
          }}
        />
      )}

      {/* Action buttons in bottom right corner */}
      <View className='absolute bottom-2 right-2 flex flex-row items-center gap-x-2 z-10'>
        {(process.status === "downloading" || isPaused) && (
          <PauseResumeButton
            processId={process.id}
            isPaused={isPaused}
            onPause={pauseDownload}
            onResume={resumeDownload}
          />
        )}
        <TouchableOpacity
          onPress={() => handleDelete(process.id)}
          accessibilityRole='button'
          accessibilityLabel={t("home.downloads.cancel_download")}
          className='p-2 bg-neutral-800 rounded-full'
        >
          <Ionicons name='close' size={20} color='red' />
        </TouchableOpacity>
      </View>

      <View className='px-3 py-1.5 flex flex-col w-full'>
        <View className='flex flex-row items-center w-full'>
          {base64Image && (
            <View className='w-14 aspect-[10/15] rounded-lg overflow-hidden mr-4'>
              <Image
                source={{
                  uri: `data:image/jpeg;base64,${base64Image}`,
                }}
                style={{
                  width: "100%",
                  height: "100%",
                }}
                contentFit='cover'
              />
            </View>
          )}
          <View
            className={`shrink mb-1 flex-1 ${isPaused || process.status === "downloading" ? "pr-24" : "pr-12"}`}
          >
            <Text className='text-xs opacity-50'>{process.item.Type}</Text>
            <Text className='font-semibold shrink'>{process.item.Name}</Text>
            <Text className='text-xs opacity-50'>
              {process.item.ProductionYear}
            </Text>

            {isTranscoding && (
              <View className='bg-purple-600/20 px-2 py-0.5 rounded-md mt-1 self-start'>
                <Text className='text-xs text-purple-400'>
                  {t("home.downloads.transcoding")}
                </Text>
              </View>
            )}

            {/* Row 1: Progress + Downloaded/Total. Wraps: "Paused · 39%" is wider than a bare
                percentage, and the size would otherwise run under the action buttons. */}
            <View className='flex flex-row flex-wrap items-center gap-x-2 mt-1.5'>
              {isPaused ? (
                <Text className='text-xs font-semibold'>
                  {t("home.downloads.paused")}
                  {sanitizedProgress > 0
                    ? ` · ${sanitizedProgress.toFixed(0)}%`
                    : ""}
                </Text>
              ) : sanitizedProgress === 0 ? (
                <ActivityIndicator size={"small"} color={"white"} />
              ) : (
                <Text className='text-xs font-semibold'>
                  {sanitizedProgress.toFixed(0)}%
                </Text>
              )}
              {downloadedAmount && (
                <Text className='text-xs opacity-75'>
                  {downloadedAmount}
                  {estimatedSize
                    ? ` / ${isTranscoding ? "~" : ""}${formatBytes(estimatedSize)}`
                    : ""}
                </Text>
              )}
            </View>

            {/* Row 2: Speed + ETA */}
            {/* No fragment here: NativeWind 2 spaces gap-x by cloning each direct
                child with a style, and a fragment cannot take one. */}
            <View className='flex flex-row items-center gap-x-2 mt-0.5'>
              {isStalled && (
                <Text className='text-xs text-yellow-400'>
                  {t("home.downloads.stalled")}
                </Text>
              )}
              {activeSpeed !== undefined && (
                <Text className='text-xs text-purple-400'>
                  {bytesToMB(activeSpeed).toFixed(2)} MB/s
                </Text>
              )}
              {activeEta && (
                <Text className='text-xs text-green-400'>
                  {t("home.downloads.eta", { eta: activeEta })}
                </Text>
              )}
            </View>
          </View>
        </View>
      </View>
    </TouchableOpacity>
  );
};
