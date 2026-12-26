import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useSetAtom, useStore } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import useRouter from "@/hooks/useAppRouter";
import { isNativePlayerPresented } from "@/modules/mpv-player";
import { useNativePlayer } from "@/providers/NativePlayerProvider";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { isNativeChromeActive, useSettings } from "@/utils/atoms/settings";
import { shuffleQueueAtom } from "@/utils/atoms/shuffleQueue";
import { liveTvBitrateRequest } from "@/utils/bitrate";
import { choosePlay } from "@/utils/cast/playTarget";
import { isLiveTvItem } from "@/utils/jellyfin/media/isLiveTvItem";
import { isPlayableItem } from "@/utils/jellyfin/media/isPlayableItem";
import { writeErrorLog } from "@/utils/log";
import {
  type PlayRequest,
  toDirectPlayerQuery,
} from "@/utils/nativePlayer/playRequest";
import { closePlayerScreens } from "@/utils/player/closeAudioScreen";
import { resetStillWatchingSession } from "@/utils/stillWatching";

interface PlayMediaOptions {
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
  /** The screen goes before its play opens (the top shelf route): the play goes on without it. */
  outlivesScreen?: boolean;
}

// Module level, not per hook: the channel grid, the guide and the Play button
// each hold their own usePlayMedia, and any of them can replace the others.
let latestPlayRequest = 0;

/**
 * Single entry point for starting video playback on mobile and TV. Routes to
 * the presented native player (isNativeChromeActive) or the JS player route;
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
  const { settings } = useSettings();
  const setShuffleQueue = useSetAtom(shuffleQueueAtom);
  const store = useStore();
  const { presentFromRequest, returnToPlayer, closePictureInPicture } =
    useNativePlayer();
  const currentSyncPlay = useSyncPlay();
  // Read when a play starts, which can be after its caller waited for something, a group left or joined meanwhile.
  const syncPlayRef = useRef(currentSyncPlay);
  syncPlayRef.current = currentSyncPlay;
  const { t } = useTranslation();

  // Aborted once the screen that asked for the play is gone.
  const screenRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const screen = new AbortController();
    screenRef.current = screen;
    return () => screen.abort();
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

      const syncPlay = syncPlayRef.current;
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
          } else {
            const itemIds = options?.queueItemIds?.length
              ? options.queueItemIds
              : [req.itemId];
            await syncPlay.playItems(
              itemIds,
              Math.max(0, itemIds.indexOf(req.itemId)),
              req.playbackPositionTicks ?? 0,
            );
          }
          // The group's launch leaves a player in its picture in picture
          // window: this play is the viewer's, who wants to see it. It may
          // come after this answer, with the window still on another film.
          returnToPlayer(req.itemId, { whenLoaded: true });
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
      // A tuner takes seconds to open a channel, a server as long to convert a
      // film. A viewer who went back meanwhile gave up on it, and the player
      // must not open over wherever they went.
      const signal = options?.outlivesScreen
        ? undefined
        : screenRef.current?.signal;
      const isCurrent = signal && (() => !signal.aborted);
      if (
        isNativeChromeActive(settings) &&
        (await presentFromRequest(req, {
          signal,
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

      // A native player left in its picture in picture window gives way, and so
      // do the audio screen, whose output sheet can start a film here, and the
      // remote's panel, beside which the page can.
      if (isNativePlayerPresented()) {
        await closePictureInPicture();
        await closePlayerScreens(store);
        if (request !== latestPlayRequest) return true;
        if (isCurrent?.() === false) return false;
      }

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
        bitrateValue: liveTvBitrateRequest(options?.item, req.bitrateValue),
      };
      router.push(`/player/direct-player?${toDirectPlayerQuery(routeReq)}`);
      return true;
    },
    [
      router,
      settings,
      setShuffleQueue,
      presentFromRequest,
      returnToPlayer,
      closePictureInPicture,
      store,
      t,
    ],
  );
};
