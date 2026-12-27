import { useAtomValue, useStore } from "jotai";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SWITCH_LOAD_WINDOW_MS } from "@/constants/Cast";
import {
  onPlayOnAction,
  onRemotePlaybackChanged,
  onRemoteTargetChanged,
  type RemoteTarget,
  type RemoteTargetState,
  remotePlayback,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";
import { nativePlayerShowNotice } from "@/modules/mpv-player/src/NativePlayerPresentation";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import { playOn } from "@/services/playOn";
import type { PlayOnState } from "@/services/playOn/controller";
import { playRequestOfDevice } from "@/services/playOn/session";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { currentPlayChoice, isLatestPlayChoice } from "@/utils/cast/playTarget";
import { describeErrorForLog } from "@/utils/describeErrorForLog";
import { getUserItemData } from "@/utils/jellyfin/user-library/getUserItemData";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { playOnRemote } from "@/utils/remotePlayer/playOnRemote";
import { secondsToTicks } from "@/utils/time";

/** What a device played as another one was chosen. */
interface Left {
  state: PlayOnState;
  at: number;
  choice: number;
}

/** Only what this phone sent goes along: what someone started on the device itself is theirs. */
const playsOurs = ({ record }: PlayOnState) =>
  record.phase === "playing" && record.queueItemIds.length > 0;

/**
 * Gives the controller of other Jellyfin clients (services/playOn) the account, the app's socket and native's presses,
 * and has it follow native's target. A press the server did not take is said on the remote.
 * A switch from one of these devices to another TV leaves it playing: a video this phone sent there goes on on the next
 * TV from where it is, as a Cast "Change" carries it, and the device left stops once the next one plays it. Music goes
 * with the audio session, and stops there the same way.
 * Mounted once, at the root, off TV; renders nothing.
 */
export function PlayOnController() {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { isConnected, send, subscribe } = useWebSocketContext();
  const { t } = useTranslation();
  const store = useStore();
  const { enabled: inGroup } = useSyncPlay();
  const latest = useRef({ t, inGroup });
  useLayoutEffect(() => {
    latest.current = { t, inGroup };
  }, [t, inGroup]);

  const userId = user?.Id;
  const serverId = user?.ServerId ?? null;
  const userName = user?.Name ?? null;
  useEffect(() => {
    playOn.configure(
      api?.accessToken && userId ? { api, userId, serverId, userName } : null,
    );
  }, [api, userId, serverId, userName]);

  useEffect(() => {
    playOn.setSocket(isConnected ? { send, subscribe } : null);
    return () => playOn.setSocket(null);
  }, [isConnected, send, subscribe]);

  useEffect(() => {
    const actions = onPlayOnAction((payload) => {
      playOn.handle(payload).catch((error) => {
        writeErrorLog(
          `Play On: ${payload.action.type} was not sent`,
          describeErrorForLog(error),
        );
        const name = remoteTarget().target?.name;
        if (name)
          void nativePlayerShowNotice(
            latest.current.t("player.play_on_not_reached", { name }),
          );
      });
    });
    const targets = onRemoteTargetChanged(playOn.followTarget);
    // A session that outlived a reload of the app's JS.
    playOn.followTarget(remoteTarget());
    return () => {
      actions.remove();
      targets.remove();
    };
  }, []);

  useEffect(() => {
    // The last state of the device controlled, and what it played as another TV was asked for.
    let held: { state: PlayOnState; at: number } | null = null;
    let left: Left | null = null;
    let stopWaiting = () => {};

    const leave = () => {
      if (held && playsOurs(held.state))
        left = { ...held, choice: currentPlayChoice() };
      held = null;
    };

    /** Stops the device left once the next TV plays what it played. */
    const stopOnceTaken = ({ state: { record } }: Left) => {
      stopWaiting();
      const check = () => {
        const next = remotePlayback();
        if (
          next.phase !== "playing" ||
          !next.itemId ||
          !record.queueItemIds.includes(next.itemId) ||
          remoteTarget().target?.id === record.deviceId
        )
          return;
        stopWaiting();
        playOn.stop(record.deviceId).catch((error) => {
          writeErrorLog(
            "Play On: the device left was not stopped",
            describeErrorForLog(error),
          );
        });
      };
      const playback = onRemotePlaybackChanged(check);
      const timer = setTimeout(() => stopWaiting(), SWITCH_LOAD_WINDOW_MS);
      stopWaiting = () => {
        clearTimeout(timer);
        playback.remove();
      };
    };

    const carryVideo = async (from: Left, next: RemoteTarget) => {
      const { played } = from.state;
      const request = played && playRequestOfDevice(played);
      const api = store.get(apiAtom);
      const user = store.get(userAtom);
      if (!request || played.isAudio || !api || !user?.Id) return;
      const userId = user.Id;
      const item = await getUserItemData({
        api,
        itemId: request.itemId,
        userId,
      });
      if (!item) return;
      // The device left played on meanwhile.
      const positionSec = played.positionSec + (Date.now() - from.at) / 1000;
      await playOnRemote(
        {
          api,
          userId,
          store,
          t: latest.current.t,
          inGroup: () => latest.current.inGroup,
        },
        {
          item,
          positionTicks: secondsToTicks(positionSec),
          mediaSourceId: request.mediaSourceId,
          audioIndex: request.audioIndex,
          subtitleIndex: request.subtitleIndex,
        },
        next,
        () =>
          !isLatestPlayChoice(from.choice) ||
          store.get(userAtom)?.Id !== userId,
      );
    };

    const followTarget = ({ state, target }: RemoteTargetState) => {
      // Let go of for no other TV: it plays on, and nothing is carried.
      if (state === "none") {
        held = null;
        left = null;
        return;
      }
      if (target && held && target.id !== held.state.record.deviceId) leave();
      if (state !== "connected" || !target || !left) return;
      const from = left;
      left = null;
      if (target.id === from.state.record.deviceId) return;
      stopOnceTaken(from);
      carryVideo(from, target).catch((error) => {
        logAndCaptureError("The video a switch carries was not sent", error);
      });
    };

    const unsubscribe = playOn.subscribe((state) => {
      if (!state) return;
      if (held && held.state.record.deviceId !== state.record.deviceId) leave();
      held = { state, at: Date.now() };
    });
    const targets = onRemoteTargetChanged(followTarget);
    return () => {
      unsubscribe();
      targets.remove();
      stopWaiting();
    };
  }, [store]);

  return null;
}
