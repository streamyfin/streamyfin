import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  BottomSheetView,
} from "@gorhom/bottom-sheet";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import React, { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TouchableOpacity, View } from "react-native";
import { BottomSheetModal } from "@/components/common/BottomSheetModal";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { useConfirmDelete } from "@/hooks/useConfirmDelete";
import { useDeletePlaylist } from "@/hooks/usePlaylistMutations";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSheetOpenState } from "@/hooks/useSheetOpenState";
import { apiAtom, userAtom } from "@/utils/atoms/api";

interface Props {
  open: boolean;
  setOpen: (open: boolean) => void;
  playlist: BaseItemDto | null;
  /** The playlist is gone. Without it, the sheet leaves the playlist's page. */
  onDeleted?: () => void;
}

export const PlaylistOptionsSheet: React.FC<Props> = ({
  open,
  setOpen,
  playlist,
  onDeleted,
}) => {
  const bottomSheetModalRef = useRef<BottomSheetModal>(null);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const deletePlaylist = useDeletePlaylist();
  const confirmDelete = useConfirmDelete();

  // Asked of the playlist itself: a list of playlists says CanDelete to anyone.
  // Jellyfin refuses with a 401, which would sign the user out.
  const {
    data: details,
    isError,
    isPaused,
    refetch,
  } = useQuery({
    queryKey: ["music-playlist-can-delete", playlist?.Id, user?.Id],
    queryFn: async () => {
      const response = await getLibraryApi(api!).getItem({
        userId: user?.Id,
        itemId: playlist!.Id!,
      });
      return { canDelete: response.data.CanDelete === true };
    },
    enabled: Boolean(open && api && user?.Id && playlist?.Id),
  });
  const canDelete = details?.canDelete === true;

  const snapPoints = useMemo(() => ["25%"], []);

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

  const handleDeletePlaylist = useCallback(() => {
    if (!playlist?.Id) return;

    confirmDelete({
      title: t("music.playlists.delete_playlist"),
      message: t("music.playlists.delete_confirm", { name: playlist.Name }),
      onConfirm: () => {
        deletePlaylist.mutate(
          { playlistId: playlist.Id! },
          {
            onSuccess: () => {
              setOpen(false);
              if (onDeleted) onDeleted();
              else router.back();
            },
          },
        );
      },
    });
  }, [playlist, deletePlaylist, setOpen, onDeleted, router, t, confirmDelete]);

  if (!playlist) return null;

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
      <BottomSheetView
        style={{
          flex: 1,
          paddingLeft: Math.max(16, insets.left),
          paddingRight: Math.max(16, insets.right),
          paddingBottom: insets.bottom,
        }}
      >
        <View className='flex-col rounded-xl overflow-hidden bg-surface-raised'>
          <TouchableOpacity
            accessibilityRole='button'
            onPress={handleDeletePlaylist}
            disabled={!canDelete}
            className={`flex-row items-center px-4 py-3.5 ${canDelete ? "" : "opacity-40"}`}
          >
            <Ionicons
              name='trash-outline'
              size={22}
              color={Colors.dangerLight}
            />
            <Text className='text-danger-light ml-4 text-base'>
              {t("music.playlists.delete_playlist")}
            </Text>
          </TouchableOpacity>
        </View>
        {details && !canDelete && (
          <Text className='text-foreground-muted text-sm mt-2 px-1'>
            {t("music.playlists.cannot_delete")}
          </Text>
        )}
        {!details && (isError || isPaused) && (
          <Text className='text-foreground-muted text-sm mt-2 px-1'>
            {t("music.playlists.delete_not_checked")}
          </Text>
        )}
        {!details && isError && (
          <TouchableOpacity
            accessibilityRole='button'
            onPress={() => refetch()}
            className='self-start mt-1 px-1 py-2'
          >
            <Text className='text-accent text-sm'>{t("home.retry")}</Text>
          </TouchableOpacity>
        )}
      </BottomSheetView>
    </BottomSheetModal>
  );
};

const _styles = StyleSheet.create({
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: Colors.surfaceHigh,
  },
});
