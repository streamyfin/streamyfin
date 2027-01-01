import { t } from "i18next";
import { View, type ViewProps } from "react-native";
import { Text } from "@/components/common/Text";
import { useDownload } from "@/providers/DownloadProvider";
import { JobStatus } from "@/providers/Downloads/types";
import type { AlbumDownload } from "@/utils/music/songDownloads";
import { AlbumDownloadCard } from "./AlbumDownloadCard";
import { DownloadCard } from "./DownloadCard";

interface ActiveDownloadsProps extends ViewProps {
  /** Music, some of it still on its way. */
  albums?: AlbumDownload[];
}

const NO_ALBUMS: AlbumDownload[] = [];

export default function ActiveDownloads({
  albums = NO_ALBUMS,
  ...props
}: ActiveDownloadsProps) {
  const { processes } = useDownload();

  // Filter out any invalid processes before rendering
  const validProcesses = processes?.filter((p) => p?.item?.Id) || [];

  if (validProcesses.length === 0 && albums.length === 0)
    return (
      <View {...props} className='bg-neutral-900 p-4 rounded-2xl'>
        <Text className='text-lg font-bold'>
          {t("home.downloads.active_download")}
        </Text>
        <Text className='opacity-50'>
          {t("home.downloads.no_active_downloads")}
        </Text>
      </View>
    );

  return (
    <View {...props} className='bg-neutral-900 p-4 rounded-2xl'>
      <Text className='text-lg font-bold mb-2'>
        {t("home.downloads.active_downloads")}
      </Text>
      <View className='gap-y-2'>
        {validProcesses.map((p: JobStatus) => (
          <DownloadCard key={p.id} process={p} />
        ))}
        {albums.map((album) => (
          <AlbumDownloadCard key={album.id} download={album} />
        ))}
      </View>
    </View>
  );
}
