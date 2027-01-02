import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { HorizontalScroll } from "@/components/common/HorizontalScroll";
import { Text } from "@/components/common/Text";
import { MusicAlbumCard } from "@/components/music/MusicAlbumCard";
import { useConfirmDelete } from "@/hooks/useConfirmDelete";
import { logAndCaptureError } from "@/utils/log";
import type { AlbumDownload } from "@/utils/music/songDownloads";
import { deleteAlbumDownload } from "@/utils/music/trackDownloads";

const CARD_WIDTH = 120;
/** Under the cover: the album, its artist, how much of it is here. */
const CARD_TEXT_HEIGHT = 72;

/** The downloaded music on the downloads screen, an album a card. */
export const DownloadedAlbumsRow = ({
  albums,
}: {
  albums: AlbumDownload[];
}) => {
  const { t } = useTranslation();
  const confirmDelete = useConfirmDelete();

  const askToDelete = (download: AlbumDownload) =>
    confirmDelete({
      title: download.album.Name ?? undefined,
      message: t("music.song_count", { count: download.songs.length }),
      onConfirm: () => {
        deleteAlbumDownload(download).catch((error) =>
          logAndCaptureError("Deleting downloaded music failed", error),
        );
      },
    });

  return (
    <View className='mb-4'>
      <Text className='text-lg font-bold px-4 mb-2'>{t("music.title")}</Text>
      <HorizontalScroll
        data={albums}
        height={CARD_WIDTH + CARD_TEXT_HEIGHT}
        keyExtractor={({ id }) => id}
        renderItem={(download) => (
          <MusicAlbumCard
            album={download.album}
            width={CARD_WIDTH}
            details={`${t("music.song_count", {
              count: download.songs.length,
            })} · ${download.size.bytesToReadable()}`}
            onLongPress={() => askToDelete(download)}
          />
        )}
      />
    </View>
  );
};
