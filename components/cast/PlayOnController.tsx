import { useAtomValue, useStore } from "jotai";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { SWITCH_LOAD_WINDOW_MS } from "@/constants/Cast";
import { PLAY_ON_REFUSED_QUIET_MS } from "@/constants/PlayOn";
import {
  onPlayOnAction,
  onRemotePlaybackChanged,
  onRemoteTargetChanged,
  type RemoteTarget,
  type RemoteTargetState,
  remotePlayback,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";
import {
  isNativePlayerPresented,
  nativePlayerShowNotice,
} from "@/modules/mpv-player/src/NativePlayerPresentation";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import { playOn } from "@/services/playOn";
import type { PlayOnState } from "@/services/playOn/controller";
import { playRequestOfDevice } from "@/services/playOn/session";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { currentPlayChoice, isLatestPlayChoice } from "@/utils/cast/playTarget";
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
 * and has it follow native's target. A press the server did not take is said: on the remote, or in an alert without one.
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
    const actions = onPlayOnAction((payload) => void playOn.handle(payload));
    // The last one held: the sheet lets go of a device as it stops it, before the server answers.
    let last = remoteTarget().target;
    const targets = onRemoteTargetChanged(({ target }) => {
      last = target ?? last;
      playOn.followTarget();
    });
    // A session that outlived a reload of the app's JS.
    playOn.followTarget();
    let toldAt = Number.NEGATIVE_INFINITY;
    const stopHearing = playOn.onRefused((deviceId) => {
      const target = remoteTarget().target ?? last;
      if (target?.id !== deviceId) return;
      const text = latest.current.t("player.play_on_not_reached", {
        name: target.name,
      });
      if (isNativePlayerPresented()) {
        void nativePlayerShowNotice(text);
        return;
      }
      // The sheet, the pad over it or the mini player: a toast would be drawn under the first two.
      if (Date.now() - toldAt < PLAY_ON_REFUSED_QUIET_MS) return;
      toldAt = Date.now();
      Alert.alert(text);
    });
    return () => {
      actions.remove();
      targets.remove();
      stopHearing();
    };
  }, []);

  useEffect(() => {
    // The last state of the device controlled, and what it played as another TV was asked for.
    let held: { state: PlayOnState; at: number } | null = null;
    let left: Left | null = null;
    /** The switch whose video goes along: let go of, it sends nothing to a TV chosen later. */
    let carrying: Left | null = null;
    let stopWaiting = () => {};

    const leave = () => {
      if (held && playsOurs(held.state))
        left = { ...held, choice: currentPlayChoice() };
      held = null;
    };

    /** Stops the device left once the next TV plays its music, which the audio session takes along itself. */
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
        void playOn.stop(record.deviceId);
      };
      const playback = onRemotePlaybackChanged(check);
      const timer = setTimeout(() => stopWaiting(), SWITCH_LOAD_WINDOW_MS);
      stopWaiting = () => {
        clearTimeout(timer);
        playback.remove();
      };
    };

    /** Plays on the next TV what the device left plays, which stops once that TV took it. */
    const carryVideo = async (from: Left, next: RemoteTarget) => {
      const { played, record } = from.state;
      const request = played && playRequestOfDevice(played);
      const api = store.get(apiAtom);
      const user = store.get(userAtom);
      if (!request || !api || !user?.Id) return;
      const userId = user.Id;
      const item = await getUserItemData({
        api,
        itemId: request.itemId,
        userId,
      });
      if (!item) return;
      // The device left played on meanwhile.
      const positionSec = played.positionSec + (Date.now() - from.at) / 1000;
      const result = await playOnRemote(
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
          carrying !== from ||
          !isLatestPlayChoice(from.choice) ||
          store.get(userAtom)?.Id !== userId,
      );
      if (result.status === "loaded") await playOn.stop(record.deviceId);
      // The remote says a load that did not start; the video plays on where it was.
      if (result.status !== "failed") return;
      writeErrorLog("The video a switch carries was not sent", result);
      if (result.noScreen)
        Alert.alert(latest.current.t("player.client_error"), result.message);
    };

    // What native says now, as the controller follows it: the event being heard can be of a change before.
    const followTarget = (heard: RemoteTargetState) => {
      const { state, target } = remoteTarget();
      // Let go of for no other TV: it plays on, and nothing is carried, also when another one is connected by now.
      if (state === "none" || heard.state === "none") {
        held = null;
        left = null;
        carrying = null;
        stopWaiting();
        return;
      }
      if (target && held && target.id !== held.state.record.deviceId) leave();
      // Heard to its end: whether the device was let go of in between is known then.
      if (heard.state !== "connected" || state !== "connected") return;
      if (!target || !left) return;
      const from = left;
      left = null;
      if (target.id === from.state.record.deviceId) return;
      if (from.state.played?.isAudio) {
        stopOnceTaken(from);
        return;
      }
      carrying = from;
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
