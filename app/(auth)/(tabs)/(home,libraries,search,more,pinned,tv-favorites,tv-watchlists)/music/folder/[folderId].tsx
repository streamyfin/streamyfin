import { useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect } from "react";
import { MusicFolderContents } from "@/components/music/MusicFolderContents";

/** A folder opened from the Folders tab of a music library. */
export default function MusicFolderScreen() {
  const { folderId, name } = useLocalSearchParams<{
    folderId: string;
    name?: string;
  }>();
  const navigation = useNavigation();

  useEffect(() => {
    navigation.setOptions({ title: name ?? "" });
  }, [navigation, name]);

  return <MusicFolderContents folderId={folderId} />;
}
