import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  BottomSheetTextInput,
  BottomSheetView,
} from "@gorhom/bottom-sheet";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Keyboard } from "react-native";
import { Button } from "@/components/Button";
import { BottomSheetModal } from "@/components/common/BottomSheetModal";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useCreatePlaylist } from "@/hooks/usePlaylistMutations";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSheetOpenState } from "@/hooks/useSheetOpenState";

interface Props {
  open: boolean;
  setOpen: (open: boolean) => void;
  onPlaylistCreated?: (playlistId: string) => void;
  initialTrackId?: string;
}

export const CreatePlaylistModal: React.FC<Props> = ({
  open,
  setOpen,
  onPlaylistCreated,
  initialTrackId,
}) => {
  const bottomSheetModalRef = useRef<BottomSheetModal>(null);
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const createPlaylist = useCreatePlaylist();

  const [name, setName] = useState("");
  const snapPoints = useMemo(() => ["40%"], []);

  useEffect(() => {
    if (open) setName("");
  }, [open]);
  const handleDismissed = useSheetOpenState(bottomSheetModalRef, open);

  const handleSheetChanges = useCallback(
    (index: number) => {
      if (index === -1) {
        setOpen(false);
        Keyboard.dismiss();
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

  const handleCreate = useCallback(async () => {
    if (!name.trim()) return;

    const result = await createPlaylist.mutateAsync({
      name: name.trim(),
      trackIds: initialTrackId ? [initialTrackId] : undefined,
    });

    if (result) {
      onPlaylistCreated?.(result);
    }
    setOpen(false);
  }, [name, createPlaylist, initialTrackId, onPlaylistCreated, setOpen]);

  const isValid = name.trim().length > 0;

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
      keyboardBehavior='interactive'
      keyboardBlurBehavior='restore'
    >
      <BottomSheetView
        style={{
          flex: 1,
          paddingLeft: Math.max(16, insets.left),
          paddingRight: Math.max(16, insets.right),
          paddingBottom: insets.bottom + 16,
        }}
      >
        <Text className='font-bold text-2xl mb-6'>
          {t("music.playlists.create_playlist")}
        </Text>

        <Text className='text-foreground-muted mb-2 text-sm'>
          {t("music.playlists.playlist_name")}
        </Text>
        <BottomSheetTextInput
          placeholder={t("music.playlists.enter_name")}
          placeholderTextColor={Colors.foregroundDisabled}
          value={name}
          onChangeText={setName}
          autoFocus
          returnKeyType='done'
          onSubmitEditing={handleCreate}
          style={{
            backgroundColor: Colors.surfaceRaised,
            borderRadius: 12,
            paddingHorizontal: 16,
            paddingVertical: 14,
            fontSize: 16,
            color: Colors.foreground,
            marginBottom: 24,
          }}
        />

        <Button
          onPress={handleCreate}
          disabled={!isValid || createPlaylist.isPending}
          className={`py-4 rounded-xl ${isValid ? "bg-purple-600" : "bg-surface-high"}`}
        >
          {createPlaylist.isPending ? (
            <ActivityIndicator color={Colors.foreground} />
          ) : (
            <Text
              className={`text-center font-semibold ${isValid ? "text-foreground" : "text-foreground-disabled"}`}
            >
              {t("music.playlists.create")}
            </Text>
          )}
        </Button>
      </BottomSheetView>
    </BottomSheetModal>
  );
};
