import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";
import { MusicFolderContents } from "@/components/music/MusicFolderContents";
import { useMusicLibraryId } from "@/components/music/MusicLibraryContext";

/** The library's top folders, as they are on disk. */
export default function FoldersScreen() {
  const libraryId = useMusicLibraryId();

  return (
    <MusicFolderContents folderId={libraryId} topInset={CHIP_ROW_HEIGHT} />
  );
}
