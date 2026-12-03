import { useAtomValue, useStore } from "jotai";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { SWITCH_CARRY_WAIT_MS } from "@/constants/Cast";
import {
  CastMediaPlayerState,
  onCastSessionEvent,
  onRemoteTargetChanged,
  type RemoteTargetState,
  remoteTarget,
  useCastDevice,
  useCastMediaStatus,
} from "@/modules/mpv-player/src/cast";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { playRequestFromReceiver } from "@/utils/cast/playRequestFromReceiver";
import {
  currentPlayChoice,
  holdForTarget,
  isLatestPlayChoice,
  waitForTarget,
} from "@/utils/cast/playTarget";
import { sendToReceiver } from "@/utils/cast/sendToReceiver";
import { switchBackInFlight, watchSwitchBack } from "@/utils/cast/switchBack";
import { getUserItemData } from "@/utils/jellyfin/user-library/getUserItemData";
import { writeErrorLog } from "@/utils/log";
import { msToTicks } from "@/utils/time";

interface PlayingVideo {
  request: NonNullable<ReturnType<typeof playRequestFromReceiver>>;
  deviceId?: string;
  /** When the status was read: the receiver played on from its estimate since. */
  readAt: number;
  playing: boolean;
}

/**
 * Mounted once for the whole app, next to the stop reporter. "Change" in the output sheet ends the session on the TV
 * left before the next one starts (cast-switch-ends-the-old-session): a video that TV was playing goes on on the next,
 * from where it was, as the music player carries its queue. A paused one stays, a Play chosen meanwhile wins, and an
 * end with no Cast TV asked for carries nothing to a later connection. Renders nothing.
 */
export function JellyfinCastSwitchCarry() {
  // Read from the store when used: the app rebuilds its api for the same account when the server address changes
  // (another Wi-Fi network), which must not drop a carry on its way. A change of account or server still does.
  const hasApi = !!useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const userId = user?.Id;
  const serverId = user?.ServerId;
  const store = useStore();
  const { t } = useTranslation();
  // Read through a ref: a language change must not drop a carry on its way.
  const tRef = useRef(t);
  tRef.current = t;
  const deviceId = useCastDevice()?.deviceId;
  const deviceRef = useRef(deviceId);
  deviceRef.current = deviceId;
  const mediaStatus = useCastMediaStatus();
  const playing = useRef<PlayingVideo | null>(null);
  // From the session's "ending" on, statuses are the session going away, not the receiver stopping.
  const ending = useRef(false);

  useEffect(() => {
    // The client going away clears the status before the end: not the receiver stopping.
    if (!mediaStatus || ending.current) return;
    const state = mediaStatus.playerState;
    const request =
      state === CastMediaPlayerState.PLAYING ||
      state === CastMediaPlayerState.BUFFERING
        ? playRequestFromReceiver(mediaStatus)
        : null;
    // The next TV's first status can come before the end of the one left (cast-switch-ends-the-old-session): only the
    // TV the video was read on says it stopped.
    if (!request && playing.current?.deviceId !== deviceRef.current) return;
    playing.current = request
      ? {
          request,
          deviceId: deviceRef.current,
          readAt: Date.now(),
          playing: state === CastMediaPlayerState.PLAYING,
        }
      : null;
  }, [mediaStatus]);

  // A Change the next TV never takes goes back to the TV left, with the carries below.
  useEffect(
    () =>
      watchSwitchBack({
        tell: (tv) =>
          Alert.alert(
            tRef.current("cast.output.switch_failed_going_back", {
              name: tv.name,
            }),
          ),
      }),
    [],
  );

  useEffect(() => {
    if (!hasApi || !userId) return;
    let wait: AbortController | null = null;
    // The play choice as the session began to end: a Play pressed from then on wins over the video carried.
    let choiceAtEnding: number | null = null;

    const carry = async (
      video: PlayingVideo,
      choice: number,
      endedAt: number,
      movedAtEnd: boolean,
    ) => {
      const controller = new AbortController();
      wait = controller;
      const isStale = () => {
        const now = store.get(userAtom);
        return (
          controller.signal.aborted ||
          !isLatestPlayChoice(choice) ||
          now?.Id !== userId ||
          now?.ServerId !== serverId
        );
      };
      const item = await getUserItemData({
        api: store.get(apiAtom),
        itemId: video.request.itemId,
        userId,
      }).catch((error) => {
        // Expected offline, as after a network loss: logged, not reported.
        writeErrorLog("Cast: reading the video a switch carries", error);
        return null;
      });
      // The music queue is the music player's to carry.
      if (!item || item.MediaType === "Audio" || isStale()) return;
      // Held as a press once the item is known to be a video: the connection would otherwise move the phone's music to
      // the next TV. Not before: held over a music track, it would drop the queue the music player carries.
      const release = holdForTarget();
      try {
        // The target can still read the TV left when the end comes, which is not the next TV. Once the target moved,
        // the TV left connected again is a reconnection, which plays on by itself.
        let moved = movedAtEnd;
        const awaited = (state: RemoteTargetState): RemoteTargetState => {
          const onLeft =
            state.state === "connected" && state.target?.id === video.deviceId;
          if (!onLeft) moved = true;
          return onLeft && !moved ? { ...state, state: "connecting" } : state;
        };
        let settled = await waitForTarget(
          () => awaited(remoteTarget()),
          (listener) => onRemoteTargetChanged((s) => listener(awaited(s))),
          { signal: controller.signal, timeoutMs: SWITCH_CARRY_WAIT_MS },
        );
        // A next TV that failed sends the app back to the TV left: the video goes back there with it.
        const wayBack =
          typeof settled !== "string" && settled.state === "none"
            ? switchBackInFlight()
            : null;
        // The session of the TV given up can still end on the way back: that end must not drop the video.
        if (wayBack && wait === controller) wait = null;
        const cameBack = wayBack ? await wayBack : null;
        if (cameBack) settled = cameBack;
        if (
          typeof settled === "string" ||
          settled.state !== "connected" ||
          settled.target?.kind !== "cast" ||
          (settled.target.id === video.deviceId && !cameBack) ||
          isStale()
        ) {
          return;
        }
        const api = store.get(apiAtom);
        if (!api) return;
        // Where the TV left was at its end: the wait for the next TV is not played time.
        const elapsed = video.playing ? endedAt - video.readAt : 0;
        // Alerts are for a press: a carry that does not start leaves the next TV as it was.
        const result = await sendToReceiver(
          { api, userId, store, t: tRef.current },
          {
            item,
            positionTicks:
              (video.request.playbackPositionTicks ?? 0) + msToTicks(elapsed),
            mediaSourceId: video.request.mediaSourceId,
            audioIndex: video.request.audioIndex,
            subtitleIndex: video.request.subtitleIndex,
          },
          settled.target,
          isStale,
        );
        // The send logs a load the TV refused, not a session gone before it.
        if (result.status === "failed") {
          writeErrorLog(
            "Cast: the video a switch carries was not sent",
            result,
          );
        }
      } finally {
        release();
      }
    };

    const subscription = onCastSessionEvent(({ event }) => {
      if (event === "started" || event === "resumed") ending.current = false;
      if (event === "ending") {
        ending.current = true;
        choiceAtEnding = currentPlayChoice();
      }
      if (event !== "ended") return;
      ending.current = false;
      const choice = choiceAtEnding ?? currentPlayChoice();
      choiceAtEnding = null;
      const video = playing.current;
      playing.current = null;
      wait?.abort();
      wait = null;
      // Read without its TV, the video cannot tell the TV left from the next one.
      const target = remoteTarget();
      if (!video?.deviceId || target.state === "none") return;
      const onLeft =
        target.state === "connected" && target.target?.id === video.deviceId;
      void carry(video, choice, Date.now(), !onLeft);
    });
    return () => {
      subscription.remove();
      wait?.abort();
    };
  }, [hasApi, userId, serverId, store]);

  return null;
}
