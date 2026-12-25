import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtom } from "jotai";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { BottomSheetModal } from "@/components/common/BottomSheetModal";
import { Input } from "@/components/common/Input";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { Colors } from "@/constants/Colors";
import { useMusicPlaylists } from "@/hooks/useMusicPlaylists";
import { useAddToPlaylist } from "@/hooks/usePlaylistMutations";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSheetOpenState } from "@/hooks/useSheetOpenState";
import { apiAtom } from "@/providers/JellyfinProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";

// Layout points, shared by the box and the image request sized from it.
const ARTWORK_SIZE = 48;

interface Props {
  open: boolean;
  setOpen: (open: boolean) => void;
  trackToAdd: BaseItemDto | null;
  onCreateNew: () => void;
}

export const PlaylistPickerSheet: React.FC<Props> = ({
  open,
  setOpen,
  trackToAdd,
  onCreateNew,
}) => {
  const bottomSheetModalRef = useRef<BottomSheetModal>(null);
  const [api] = useAtom(apiAtom);
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const addToPlaylist = useAddToPlaylist();

  const [search, setSearch] = useState("");
  const snapPoints = useMemo(() => ["75%"], []);

  const { data: playlists, isLoading } = useMusicPlaylists(open);

  const filteredPlaylists = useMemo(() => {
    if (!playlists) return [];
    if (!search) return playlists;
    return playlists.filter((playlist) =>
      playlist.Name?.toLowerCase().includes(search.toLowerCase()),
    );
  }, [playlists, search]);

  const showSearch = (playlists?.length || 0) > 10;

  useEffect(() => {
    if (open) setSearch("");
  }, [open]);
  const handleDismissed = useSheetOpenState(bottomSheetModalRef, open);

  const handleSheetChanges = useCallback(
    (index: number) => {
      if (index === -1) {
        setOpen(false);
      }
    },
    [setOpen],
  );

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
      />
    ),
    [],
  );

  const handleSelectPlaylist = useCallback(
    async (playlist: BaseItemDto) => {
      if (!trackToAdd?.Id || !playlist.Id) return;

      await addToPlaylist.mutateAsync({
        playlistId: playlist.Id,
        trackIds: [trackToAdd.Id],
        playlistName: playlist.Name || undefined,
      });

      setOpen(false);
    },
    [trackToAdd, addToPlaylist, setOpen],
  );

  const handleCreateNew = useCallback(() => {
    setOpen(false);
    setTimeout(() => {
      onCreateNew();
    }, 300);
  }, [onCreateNew, setOpen]);

  return (
    <BottomSheetModal
      ref={bottomSheetModalRef}
      onDismiss={handleDismissed}
      index={0}
      snapPoints={snapPoints}
      onChange={handleSheetChanges}
      backdropComponent={renderBackdrop}
      handleIndicatorStyle={{
        backgroundColor: Colors.white,
      }}
      backgroundStyle={{
        backgroundColor: Colors.surface,
      }}
    >
      <BottomSheetScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingLeft: Math.max(16, insets.left),
          paddingRight: Math.max(16, insets.right),
          paddingBottom: insets.bottom + 16,
        }}
      >
        <Text className='font-bold text-2xl mb-2'>
          {t("music.track_options.add_to_playlist")}
        </Text>
        <Text className='text-foreground-disabled mb-4'>
          {trackToAdd?.Name}
        </Text>

        {showSearch && (
          <Input
            placeholder={t("music.playlists.search_playlists")}
            className='mb-4 border-surface-raised border'
            value={search}
            onChangeText={setSearch}
            returnKeyType='done'
          />
        )}

        {/* Create New Playlist Button */}
        <TouchableOpacity
          onPress={handleCreateNew}
          className='flex-row items-center bg-primary-subtle rounded-xl px-4 py-3.5 mb-4'
        >
          <View className='w-12 h-12 rounded-lg bg-primary items-center justify-center mr-3'>
            <Ionicons name='add' size={28} color={Colors.foreground} />
          </View>
          <Text className='text-accent font-semibold text-base'>
            {t("music.playlists.create_new")}
          </Text>
        </TouchableOpacity>

        {isLoading ? (
          <View className='py-8 items-center'>
            <ActivityIndicator color={Colors.primary} />
          </View>
        ) : filteredPlaylists.length === 0 ? (
          <View className='py-8 items-center'>
            <Text className='text-foreground-disabled'>
              {search ? t("search.no_results") : t("music.no_playlists")}
            </Text>
          </View>
        ) : (
          <View className='rounded-xl overflow-hidden bg-surface-raised'>
            {filteredPlaylists.map((playlist, index) => {
              const imageUrl = getItemImageUrl(api, playlist, "primary", {
                width: ARTWORK_SIZE,
                height: ARTWORK_SIZE,
              });
              return (
                <View key={playlist.Id}>
                  <TouchableOpacity
                    onPress={() => handleSelectPlaylist(playlist)}
                    className='flex-row items-center px-4 py-3'
                    disabled={addToPlaylist.isPending}
                  >
                    <View
                      style={{
                        width: ARTWORK_SIZE,
                        height: ARTWORK_SIZE,
                        borderRadius: 6,
                        overflow: "hidden",
                        backgroundColor: Colors.surface,
                        marginRight: 12,
                      }}
                    >
                      {imageUrl ? (
                        <ArtworkImage
                          source={{ uri: imageUrl }}
                          style={{ width: "100%", height: "100%" }}
                          contentFit='cover'
                          cachePolicy='memory-disk'
                        />
                      ) : (
                        <View className='flex-1 items-center justify-center bg-surface-raised'>
                          <Ionicons
                            name='musical-note'
                            size={20}
                            color={Colors.foregroundDisabled}
                          />
                        </View>
                      )}
                    </View>
                    <View className='flex-1'>
                      <Text
                        numberOfLines={1}
                        className='text-foreground text-base'
                      >
                        {playlist.Name}
                      </Text>
                      <Text className='text-foreground-disabled text-sm'>
                        {playlist.ChildCount} {t("music.tabs.tracks")}
                      </Text>
                    </View>
                    {addToPlaylist.isPending && (
                      <ActivityIndicator size='small' color={Colors.primary} />
                    )}
                  </TouchableOpacity>
                  {index < filteredPlaylists.length - 1 && (
                    <View style={styles.separator} />
                  )}
                </View>
              );
            })}
          </View>
        )}
      </BottomSheetScrollView>
    </BottomSheetModal>
  );
};

const styles = StyleSheet.create({
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: Colors.surfaceHigh,
  },
});
