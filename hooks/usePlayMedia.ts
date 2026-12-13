import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import useRouter from "@/hooks/useAppRouter";
import {
  type ExternalPlayerOptions,
  useExternalPlayer,
} from "@/hooks/useExternalPlayer";
import { isNativePlayerPresented } from "@/modules/mpv-player";
import { useNativePlayer } from "@/providers/NativePlayerProvider";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import {
  isExternalPlayerSupported,
  isNativeChromeActive,
  useSettings,
} from "@/utils/atoms/settings";
import { shuffleQueueAtom } from "@/utils/atoms/shuffleQueue";
import { liveTvBitrateRequest } from "@/utils/bitrate";
import {
  choosePlay,
  currentPlayChoice,
  isLatestPlayChoice,
} from "@/utils/cast/playTarget";
import { shouldUseExternalPlayer } from "@/utils/externalPlayer";
import { isLiveTvItem } from "@/utils/jellyfin/media/isLiveTvItem";
import { isPlayableItem } from "@/utils/jellyfin/media/isPlayableItem";
import { getUserItemData } from "@/utils/jellyfin/user-library/getUserItemData";
import { writeErrorLog } from "@/utils/log";
import {
  type PlayRequest,
  toDirectPlayerQuery,
} from "@/utils/nativePlayer/playRequest";
import { resetStillWatchingSession } from "@/utils/stillWatching";

/** The ExternalPlayerOptions only apply when the request goes to another app. */
interface PlayMediaOptions extends ExternalPlayerOptions {
  /** Shuffle sets the queue right before playing — don't clear it. */
  preserveShuffleQueue?: boolean;
  /** Complete ordered video queue; the requested item selects its start index. */
  queueItemIds?: string[];
  /**
   * Pass when available: lets the chooser refuse an item that has nothing to
   * play before a player is opened, and keep Live TV (Program/TvChannel) out
   * of a SyncPlay group.
   */
  item?: BaseItemDto | null;
  /**
   * `item` is the server's whole answer for it (an item lookup, not a list's partial item): the native player
   * takes it rather than fetching it again.
   */
  itemIsComplete?: boolean;
  /**
   * Another app (true) or Streamyfin (false), as the user picked in the play
   * button's sheet. Unset, settings.externalPlayerMode decides.
   */
  externalPlayer?: boolean;
}

// Module level, not per hook: the channel grid, the guide and the Play button
// each hold their own usePlayMedia, and any of them can replace the others.
let latestPlayRequest = 0;

/**
 * Single entry point for starting video playback on mobile and TV. Routes to
 * another player app (settings.externalPlayerMode), the presented
 * native player (isNativeChromeActive) or the JS player route;
 * any native decline (unsupported platform, config/present failure)
 * falls through to the route, so a broken native path can never block
 * playback. The engine — selected via settings.videoPlayer — travels inside
 * the presented config and renders in the JS route's VideoPlayerView.
 * Resolves false when nothing plays and no newer play took over: refused (the
 * user is told), or dropped under a native player still presented. A caller
 * that stopped something for this play (Continue here) then says so.
 */
export const usePlayMedia = () => {
  const router = useRouter();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { settings } = useSettings();
  const setShuffleQueue = useSetAtom(shuffleQueueAtom);
  const { presentFromRequest } = useNativePlayer();
  const syncPlay = useSyncPlay();
  const playExternally = useExternalPlayer();
  const { t } = useTranslation();

  // False once the screen that asked for the play is gone.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  return useCallback(
    async (req: PlayRequest, options?: PlayMediaOptions): Promise<boolean> => {
      // Any play asked here is the latest choice, whatever started it (a Shuffle among them): a Continue here or a
      // receiver load still on its way gives way to it.
      choosePlay();
      // A Book, a Season or a folder has no stream: both players would open,
      // get a 400 from the server and leave the user on a dead screen. Say
      // why instead, and leave the shuffle queue and auto-play chain alone.
      if (options?.item && !isPlayableItem(options.item)) {
        Alert.alert(t("player.error"), t("player.unsupported_item_type"));
        return false;
      }

      const isLive = isLiveTvItem(options?.item);

      if (syncPlay.enabled) {
        if (req.offline || isLive) {
          Alert.alert(t("syncplay.title"), t("syncplay.online_video_only"));
          return false;
        }
        try {
          // Already in the group's queue: start it there and keep the queue.
          // Anything else replaces the queue, as playing does in Jellyfin.
          const queued = options?.queueItemIds?.length
            ? undefined
            : syncPlay.playlist.find((entry) => entry.ItemId === req.itemId);
          if (queued) {
            await syncPlay.requestPlaylistItem(queued.PlaylistItemId);
            return true;
          }
          const itemIds = options?.queueItemIds?.length
            ? options.queueItemIds
            : [req.itemId];
          await syncPlay.playItems(
            itemIds,
            Math.max(0, itemIds.indexOf(req.itemId)),
            req.playbackPositionTicks ?? 0,
          );
          return true;
        } catch {
          Alert.alert(t("syncplay.title"), t("syncplay.errors.request_failed"));
          return false;
        }
      }

      // Moved from PlayButton.goToPlayer: a fresh play starts a new "Still
      // watching?" session and cancels any active shuffle queue.
      resetStillWatchingSession();
      if (!options?.preserveShuffleQueue) {
        setShuffleQueue(null);
      }

      const request = ++latestPlayRequest;
      // A receiver load counts only as a play choice, not as a request here.
      const choice = currentPlayChoice();
      const superseded = () =>
        request !== latestPlayRequest || !isLatestPlayChoice(choice);

      const checkExternal = (candidate?: BaseItemDto | null) =>
        isExternalPlayerSupported &&
        shouldUseExternalPlayer(
          settings.externalPlayerMode,
          candidate,
          options?.externalPlayer,
        );

      // An id alone gives the other app no title or resume position, and hides
      // Live TV from the check: fetch the item, as the in-app players do. A
      // download always carries its item. The in-app players fetch their own.
      let item = options?.item;
      if (!item && !req.offline && checkExternal(item)) {
        item = await getUserItemData({
          api,
          userId: user?.Id,
          itemId: req.itemId,
        }).catch((error) => {
          writeErrorLog(
            "Item for the external player could not be fetched",
            error instanceof Error ? error.message : String(error),
          );
          return null;
        });
        // A newer play started while the item loaded.
        if (superseded()) return true;
        // The server did not answer, don't allow a fallback to the local player when external player is requested.
        if (!item) {
          Alert.alert(
            t("player.error"),
            t("player.an_error_occurred_while_playing_the_video"),
          );
          return false;
        }
      }

      if (checkExternal(item)) {
        if (await playExternally(req, item, options)) return true;
        // A newer play started while the handoff ran.
        if (superseded()) return true;
        // Same rule as the native path: a broken handoff must not block playback.
        Alert.alert(
          t("player.error"),
          t("home.settings.external_player.open_failed"),
        );
      }

      // A tuner takes seconds to open a channel. A viewer who went back
      // meanwhile gave up on it, and the player must not open over wherever
      // they went. Live only: the top shelf route replaces itself with Home
      // before it plays a video, which must still open.
      const isCurrent = isLiveTvItem(item)
        ? () => mountedRef.current
        : undefined;
      if (
        isNativeChromeActive(settings) &&
        (await presentFromRequest(req, {
          isCurrent,
          item:
            options?.itemIsComplete && options.item ? options.item : undefined,
        }))
      ) {
        return true;
      }

      // A newer play started while this one negotiated (a live channel takes
      // seconds to open, long enough to press it again), or the viewer left.
      // Neither is a decline: the newer request owns the player, and nobody
      // is waiting for this one.
      if (request !== latestPlayRequest) return true;
      if (isCurrent?.() === false) return false;

      // Never stack the JS route under a still-presented native player (a
      // failed in-place swap keeps the old native session on screen). From
      // the user's side this is a Play tap that did nothing, so record it.
      if (isNativePlayerPresented()) {
        writeErrorLog(
          "Play request dropped: native player still presented after failed present",
        );
        return false;
      }

      const routeReq: PlayRequest = {
        ...req,
        bitrateValue: liveTvBitrateRequest(item, req.bitrateValue),
      };
      router.push(`/player/direct-player?${toDirectPlayerQuery(routeReq)}`);
      return true;
    },
    [
      router,
      api,
      user?.Id,
      settings,
      setShuffleQueue,
      presentFromRequest,
      playExternally,
      syncPlay,
      t,
    ],
  );
};
