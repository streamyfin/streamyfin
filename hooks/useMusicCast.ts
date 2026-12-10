import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import {
  RECEIVER_LOAD_TIMEOUT_MS,
  RECEIVER_MAX_QUEUE_ITEMS,
} from "@/constants/Cast";
import useRouter from "@/hooks/useAppRouter";
import {
  CastState,
  dismissOutputPicker,
  PlayServicesState,
  playServicesState,
  showPlayServicesErrorDialog,
  useCastClient,
  useCastDevice,
  useCastState,
} from "@/modules/mpv-player/src/cast";
import {
  castToJellyfinReceiver,
  currentReceiverName,
  queueWindow,
  receiverNameFor,
} from "@/utils/cast/jellyfinReceiver";
import { castNotStartedMessage } from "@/utils/cast/receiverLoadErrorMessage";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";

interface UseMusicCastOptions {
  api: Api | null;
  userId: string | undefined;
}

interface CastQueueOptions {
  queue: BaseItemDto[];
  startIndex: number;
  /** Where the first track starts, in ticks: a paused queue goes on from there. */
  startPositionTicks?: number;
  /**
   * True once the cast is out of date, the account switched say: checked
   * after each wait, so a queue of the previous account is never sent.
   */
  isStale?: () => boolean;
  /**
   * Whether the app's music player opens once the receiver plays; true by
   * default. A cast from the music player itself, or one with no press behind
   * it, leaves it closed.
   */
  openMusicPlayer?: boolean;
}

/**
 * Hook for casting music to Chromecast with full queue support
 */
export const useMusicCast = ({ api, userId }: UseMusicCastOptions) => {
  const { t } = useTranslation();
  const router = useRouter();
  const client = useCastClient();
  const castState = useCastState();
  const castDeviceName = receiverNameFor(useCastDevice());

  const isConnected = castState === CastState.CONNECTED;

  /**
   * Cast a queue of tracks to Chromecast. The receiver keeps the queue and
   * moves through it on its own.
   */
  const castQueue = useCallback(
    async ({
      queue,
      startIndex,
      startPositionTicks,
      isStale,
      openMusicPlayer = true,
    }: CastQueueOptions): Promise<boolean> => {
      if (!client || !api || !userId) {
        console.warn("Cannot cast: missing client, api, or userId");
        return false;
      }

      try {
        // Check Play Services state (Android)
        const state = playServicesState();
        if (state && state !== PlayServicesState.SUCCESS) {
          showPlayServicesErrorDialog(state);
          return false;
        }

        // The receiver reloads each track from the server itself, so the
        // queue is sent as bare item ids; the item cap still guards the 64 KB
        // Cast message limit.
        const queueToSend = queueWindow(
          queue,
          startIndex,
          RECEIVER_MAX_QUEUE_ITEMS,
        );

        // Auto-cast fires on the render the session connects, before the
        // device hook has resolved, so the name is read from the session.
        const receiverName = (await currentReceiverName()) ?? castDeviceName;
        if (isStale?.()) return false;

        const outcome = await castToJellyfinReceiver(
          client,
          { api, userId, receiverName },
          startPositionTicks
            ? { ...queueToSend, startPositionTicks }
            : queueToSend,
          RECEIVER_LOAD_TIMEOUT_MS,
          isStale,
        );
        // The wait for the receiver's load outlives the screen that started
        // it: neither the expanded controls nor an error alert may follow.
        if (isStale?.()) return false;

        const notStarted = castNotStartedMessage(t, outcome);
        if (notStarted) {
          writeErrorLog("Chromecast did not start the music queue", outcome);
          Alert.alert(t("player.client_error"), notStarted);
          return false;
        }
        if (outcome.status !== "loaded") return false;

        if (openMusicPlayer) {
          // A queue moved from the output sheet: the sheet goes first, as it went for develop's expanded controls,
          // or the music player opens under it.
          await dismissOutputPicker();
          // The route the music mini player opens.
          router.push("/(auth)/now-playing");
        }
        return true;
      } catch (error) {
        logAndCaptureError("Casting music queue failed", error);
        // The caller starts a cast and moves on, so nothing else would tell
        // the user the queue never reached the TV. A stale one left already.
        if (!isStale?.()) {
          Alert.alert(
            t("player.client_error"),
            t("player.chromecast_playback_failed"),
          );
        }
        return false;
      }
    },
    [client, api, userId, castDeviceName, t, router],
  );

  /**
   * Cast a single track to Chromecast
   */
  const castTrack = useCallback(
    async (track: BaseItemDto): Promise<boolean> => {
      return castQueue({ queue: [track], startIndex: 0 });
    },
    [castQueue],
  );

  /**
   * Stop casting and disconnect
   */
  const stopCasting = useCallback(async () => {
    if (client) {
      await client.stop();
    }
  }, [client]);

  return {
    client,
    isConnected,
    castState,
    castQueue,
    castTrack,
    stopCasting,
  };
};
