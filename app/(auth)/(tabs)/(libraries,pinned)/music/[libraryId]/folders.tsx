import { MusicFolderContents } from "@/components/music/MusicFolderContents";
import { useMusicLibraryId } from "@/components/music/MusicLibraryContext";
import { useChipTabsInset } from "@/hooks/useChipTabsInset";

/** The library's top folders, as they are on disk. */
export default function FoldersScreen() {
  const libraryId = useMusicLibraryId();
  const { bottom: topInset } = useChipTabsInset();

  return <MusicFolderContents folderId={libraryId} topInset={topInset} />;
}
