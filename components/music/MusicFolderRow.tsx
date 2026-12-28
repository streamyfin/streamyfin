import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type React from "react";
import { useCallback } from "react";
import { TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { musicFolderName } from "@/utils/music/musicFolders";

interface Props {
  folder: BaseItemDto;
}

/**
 * A folder in the Folders tab. It opens as a folder even when the server typed
 * it as an album, so a library sorted into folders is browsed as it is on disk.
 */
export const MusicFolderRow: React.FC<Props> = ({ folder }) => {
  const router = useRouter();
  const name = musicFolderName(folder);

  const handlePress = useCallback(() => {
    router.push({
      pathname: "/music/folder/[folderId]",
      params: { folderId: folder.Id!, name },
    });
  }, [router, folder.Id, name]);

  return (
    <TouchableOpacity
      onPress={handlePress}
      accessibilityRole='button'
      className='flex-row items-center py-3 px-4'
    >
      <View className='w-11 h-11 rounded-md bg-surface-raised items-center justify-center'>
        <Ionicons name='folder' size={22} color={Colors.foreground} />
      </View>
      <Text className='flex-1 ml-3 text-foreground' numberOfLines={1}>
        {name}
      </Text>
      <Ionicons
        name='chevron-forward'
        size={18}
        color={Colors.foregroundDisabled}
      />
    </TouchableOpacity>
  );
};
