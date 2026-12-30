import { Ionicons } from "@expo/vector-icons";
import { useAtomValue } from "jotai";
import { TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom } from "@/providers/JellyfinProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import type { MusicShortcut } from "@/utils/music/startShortcuts";

const PAGE_PADDING = 16;
const GAP = 8;
const HEIGHT = 56;
/** From here the page takes four side by side: a phone held sideways, a tablet. */
const WIDE_PAGE = 600;

/** The last played playlists and albums, small and close to hand. */
export const MusicShortcutGrid = ({
  shortcuts,
}: {
  shortcuts: MusicShortcut[];
}) => {
  const api = useAtomValue(apiAtom);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = usePageDimensions();
  const width = windowWidth - insets.left - insets.right - PAGE_PADDING * 2;
  const columns = width >= WIDE_PAGE ? 4 : 2;
  // Rounded down: a fraction too many would wrap the row's last one.
  const tileWidth = Math.floor((width - GAP * (columns - 1)) / columns);

  const open = ({ kind, id }: MusicShortcut) =>
    kind === "playlist"
      ? router.push({
          pathname: "/music/playlist/[playlistId]",
          params: { playlistId: id },
        })
      : router.push({
          pathname: "/music/album/[albumId]",
          params: { albumId: id },
        });

  return (
    <View
      className='flex-row flex-wrap mb-6'
      style={{
        gap: GAP,
        marginLeft: PAGE_PADDING + insets.left,
        marginRight: PAGE_PADDING + insets.right,
      }}
    >
      {shortcuts.map((shortcut) => {
        const imageUrl = getItemImageUrl(
          api,
          shortcut.item,
          shortcut.kind === "playlist" ? "primary" : "album",
          { width: HEIGHT, height: HEIGHT },
        );
        return (
          <TouchableOpacity
            key={shortcut.id}
            accessibilityRole='button'
            accessibilityLabel={shortcut.name}
            onPress={() => open(shortcut)}
            style={{ width: tileWidth, height: HEIGHT }}
            className='flex-row items-center rounded-md overflow-hidden bg-surface-raised'
          >
            <View
              style={{ width: HEIGHT, height: HEIGHT }}
              className='items-center justify-center bg-surface-high'
            >
              {imageUrl ? (
                <ArtworkImage
                  source={{ uri: imageUrl }}
                  style={{ width: "100%", height: "100%" }}
                  contentFit='cover'
                  cachePolicy='memory-disk'
                />
              ) : (
                <Ionicons
                  name={shortcut.kind === "playlist" ? "list" : "disc"}
                  size={24}
                  color={Colors.foregroundMuted}
                />
              )}
            </View>
            <Text
              numberOfLines={2}
              className='flex-1 text-foreground text-sm font-semibold mx-2.5'
            >
              {shortcut.name}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};
