import { useAtomValue, useStore } from "jotai";
import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useNativePlayer } from "@/providers/NativePlayerProvider";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { logAndCaptureError } from "@/utils/log";
import { openRemoteOnDevice } from "@/utils/remotePlayer/openRemoteOnDevice";

/** Opens the remote on another Jellyfin client, by its device id; one that cannot be controlled is said. */
export const useOpenRemoteOnDevice = () => {
  const api = useAtomValue(apiAtom);
  const userId = useAtomValue(userAtom)?.Id;
  const store = useStore();
  const { t } = useTranslation();
  const { closePictureInPicture } = useNativePlayer();
  // One at a time: native refuses a second screen over the first.
  const opening = useRef(false);

  return useCallback(
    async (deviceId: string, name: string) => {
      if (!api || !userId || opening.current) return;
      opening.current = true;
      try {
        // A film in its picture in picture window is still the player native presents.
        await closePictureInPicture();
        const shown = await openRemoteOnDevice(
          { api, userId, store, t },
          deviceId,
        );
        if (shown === "unavailable")
          Alert.alert(t("player.play_on_not_reached", { name }));
      } catch (error) {
        logAndCaptureError("The remote player failed to open", error);
      } finally {
        opening.current = false;
      }
    },
    [api, userId, store, t, closePictureInPicture],
  );
};
