import { useAtomValue, useStore } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AppState } from "react-native";
import { SWITCH_CARRY_WAIT_MS, SWITCH_LOAD_WINDOW_MS } from "@/constants/Cast";
import {
  CastMediaPlayerState,
  type CastMediaStatus,
  onCastSessionEvent,
  onRemoteTargetChanged,
  type RemoteTarget,
  type RemoteTargetState,
  remoteTarget,
  useCastDevice,
  useCastMediaStatus,
} from "@/modules/mpv-player/src/cast";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { receiverItemId } from "@/utils/cast/jellyfinReceiver";
import { playRequestFromReceiver } from "@/utils/cast/playRequestFromReceiver";
import {
  currentPlayChoice,
  holdForTarget,
  isLatestPlayChoice,
  waitForTarget,
} from "@/utils/cast/playTarget";
import {
  currentSwitchBack,
  isSwitchUndecided,
  markSwitchCarried,
  watchSwitchBack,
} from "@/utils/cast/switchBack";
import { getUserItemData } from "@/utils/jellyfin/user-library/getUserItemData";
import { writeErrorLog } from "@/utils/log";
import { onAppForeground } from "@/utils/onAppForeground";
import { playOnRemote } from "@/utils/remotePlayer/playOnRemote";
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
 * from where it was, as the music player carries its queue. The next one can be a Play On device, which has no way back:
 * its connection dials nothing that could fail. A paused one stays, a Play chosen meanwhile wins, and an
 * end with no Cast TV asked for carries nothing to a later connection. The video goes through the remote player, which
 * takes it in place when it is up and opens on it otherwise. Renders nothing.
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
  const { enabled: inGroup } = useSyncPlay();
  const inGroupRef = useRef(inGroup);
  inGroupRef.current = inGroup;
  const deviceId = useCastDevice()?.deviceId;
  const deviceRef = useRef(deviceId);
  deviceRef.current = deviceId;
  const mediaStatus = useCastMediaStatus();
  const playing = useRef<PlayingVideo | null>(null);
  // The video a Change carries, from the end of the TV left until the next TV plays it: lost before, it goes back with
  // the way back. `on` is the TV it was sent to, null while the carry still reads the item or waits for that TV;
  // `choice` the play choice the carry began with, which a Play chosen since wins over on the way back too.
  const loading = useRef<{
    on: string | null;
    video: PlayingVideo;
    until: number;
    choice: number;
  } | null>(null);
  // From the "ending" of the session or of the target on, whichever comes first, statuses are the session going away,
  // not the receiver stopping. `stoppedAt`: when its media went meanwhile.
  const ending = useRef(false);
  const stoppedAt = useRef<number | null>(null);
  const statusNow = useRef(mediaStatus);

  const noteStatus = useCallback((mediaStatus: CastMediaStatus) => {
    const state = mediaStatus.playerState;
    // Played on the next TV, the video is that TV's. Another item playing there (another phone's cast) is not it,
    // unless a Play chosen since put it there: the video then lost the way back to it.
    if (
      state === CastMediaPlayerState.PLAYING &&
      loading.current &&
      loading.current.on === deviceRef.current &&
      (receiverItemId(mediaStatus) === loading.current.video.request.itemId ||
        !isLatestPlayChoice(loading.current.choice))
    )
      loading.current = null;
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
  }, []);
  useEffect(() => {
    statusNow.current = mediaStatus;
    // The client going away clears the status before the end: not the receiver stopping.
    if (!mediaStatus) return;
    if (!ending.current) noteStatus(mediaStatus);
    else if (mediaStatus.playerState === CastMediaPlayerState.IDLE)
      stoppedAt.current ??= Date.now();
  }, [mediaStatus, noteStatus]);

  // A Change the next TV never takes goes back to the TV left, with the carries below. On Android the Cast remote is
  // an activity of its own, which pauses the app's: an alert asked for then is lost (android-alert-lost-while-paused).
  // It waits for the app, and is said then only if that way back is still on.
  useEffect(() => {
    const say = (tv: RemoteTarget) =>
      Alert.alert(
        tRef.current("cast.output.switch_failed_going_back", {
          name: tv.name,
        }),
      );
    let waiting: {
      tv: RemoteTarget;
      wayBack: ReturnType<typeof currentSwitchBack>;
    } | null = null;
    const stopWatching = watchSwitchBack({
      tell: (tv) => {
        if (AppState.currentState === "active") say(tv);
        else waiting = { tv, wayBack: currentSwitchBack() };
      },
    });
    const stopWaiting = onAppForeground(() => {
      const told = waiting;
      waiting = null;
      if (told?.wayBack && currentSwitchBack() === told.wayBack) say(told.tv);
    });
    return () => {
      stopWatching();
      stopWaiting();
    };
  }, []);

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
      // The TV whose end the video is carried from: the one it was read on, or a next TV lost while it loaded.
      left = video.deviceId,
      // Lost with no target, the video goes back with the way back or nowhere, once the item is read: the target change
      // that starts the way back can come after the end (Android, bench 8).
      backOnly = false,
      // Marked carried once it reaches another TV: an end heard before the target moved has no next TV to mark yet.
      markOnArrival = false,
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
      // Where the TV left was at its end: the wait for the next TV is not played time.
      const elapsed = video.playing ? endedAt - video.readAt : 0;
      const positionTicks =
        (video.request.playbackPositionTicks ?? 0) + msToTicks(elapsed);
      const sent = {
        on: null as string | null,
        video: {
          ...video,
          request: { ...video.request, playbackPositionTicks: positionTicks },
          playing: false,
        },
        until: 0,
        choice,
      };
      loading.current = sent;
      // The target is read once the item is: a TV lost meanwhile stays a loss, whichever TV is chosen by then.
      let lost = false;
      let unmarkArrival: (() => void) | null = null;
      const unmark = () => {
        unmarkArrival?.();
        unmarkArrival = null;
      };
      const lossWatch = backOnly
        ? null
        : onRemoteTargetChanged((state) => {
            if (state.state === "none") {
              lost = true;
              return;
            }
            if (
              markOnArrival &&
              !lost &&
              !unmarkArrival &&
              !isStale() &&
              state.state === "connected" &&
              state.target?.kind === "cast" &&
              state.target.id !== left
            ) {
              unmarkArrival = markSwitchCarried(video.request.itemId, choice);
            }
          });
      const item = await getUserItemData({
        api: store.get(apiAtom),
        itemId: video.request.itemId,
        userId,
      }).catch((error) => {
        // Expected offline, as after a network loss: logged, not reported.
        writeErrorLog("Cast: reading the video a switch carries", error);
        return null;
      });
      lossWatch?.remove();
      // The music queue is the music player's to carry.
      if (!item || item.MediaType === "Audio" || isStale()) {
        unmark();
        if (loading.current === sent) loading.current = null;
        return;
      }
      // Held as a press once the item is known to be a video: the connection would otherwise move the phone's music to
      // the next TV. Not before: held over a music track, it would drop the queue the music player carries.
      const release = holdForTarget();
      try {
        // The target can still read the TV left when the end comes, which is not the next TV. Once the target moved,
        // the TV left connected again is a reconnection, which plays on by itself.
        let moved = movedAtEnd;
        const awaited = (state: RemoteTargetState): RemoteTargetState => {
          const onLeft =
            state.state === "connected" && state.target?.id === left;
          if (!onLeft) moved = true;
          return onLeft && !moved ? { ...state, state: "connecting" } : state;
        };
        let settled =
          backOnly || lost
            ? null
            : await waitForTarget(
                () => awaited(remoteTarget()),
                (listener) =>
                  onRemoteTargetChanged((s) => listener(awaited(s))),
                { signal: controller.signal, timeoutMs: SWITCH_CARRY_WAIT_MS },
              );
        // A next TV that failed sends the app back to the TV left: the video goes back there with it. That way back can
        // be over by now (a slow server reading the item): the TV left connected again is then that way back.
        const wayBack =
          backOnly ||
          lost ||
          (settled !== null &&
            typeof settled !== "string" &&
            (settled.state === "none" ||
              (settled.state === "connected" && settled.target?.id === left)))
            ? currentSwitchBack()
            : null;
        // The session of the TV given up can still end on the way back: that end must not drop the video.
        if (wayBack && wait === controller) wait = null;
        if (wayBack && loading.current === sent) loading.current = null;
        const cameBack = wayBack ? await wayBack : null;
        if (cameBack) settled = cameBack;
        if (
          !settled ||
          typeof settled === "string" ||
          settled.state !== "connected" ||
          !settled.target ||
          ((settled.target.id === left || lost) && !cameBack) ||
          isStale()
        ) {
          return;
        }
        const api = store.get(apiAtom);
        if (!api) return;
        if (!cameBack) {
          sent.on = settled.target.id;
          sent.until = Date.now() + SWITCH_LOAD_WINDOW_MS;
          if (markOnArrival && !unmarkArrival)
            markSwitchCarried(video.request.itemId, choice);
        }
        // Alerts are for a press: a load the next TV does not start is said on the remote player, with Play here.
        const result = await playOnRemote(
          {
            api,
            userId,
            store,
            t: tRef.current,
            inGroup: () => inGroupRef.current,
          },
          {
            item,
            positionTicks,
            mediaSourceId: video.request.mediaSourceId,
            audioIndex: video.request.audioIndex,
            subtitleIndex: video.request.subtitleIndex,
          },
          settled.target,
          isStale,
        );
        // A remote player that could not open is only logged. With the iPad's panel closed by hand none was to open: the
        // film stopped on the TV left, and nothing else says why.
        if (result.status === "failed") {
          writeErrorLog(
            "Cast: the video a switch carries was not sent",
            result,
          );
          if (result.noScreen)
            Alert.alert(tRef.current("player.client_error"), result.message);
        }
      } finally {
        release();
        // Never sent, the video has nothing to go back from.
        if (!sent.on) {
          unmark();
          if (loading.current === sent) loading.current = null;
        }
      }
    };

    const begin = () => {
      if (ending.current) return;
      ending.current = true;
      choiceAtEnding = currentPlayChoice();
    };
    const finish = () => {
      ending.current = false;
      choiceAtEnding = null;
      stoppedAt.current = null;
    };
    // A receiver left for a Play On device is stopped as by a Stop: the target ends first, then the media goes, and the
    // session says it ends once the server has that stop. Heard by event: native's state is past it already.
    const targetSubscription = onRemoteTargetChanged(({ state, target }) => {
      if (state === "ending" && target?.kind === "cast") {
        begin();
      } else if (
        ending.current &&
        state === "connected" &&
        target?.id === deviceRef.current
      ) {
        // It kept its session: what it plays now is what it said meanwhile.
        finish();
        if (statusNow.current) noteStatus(statusNow.current);
      }
    });
    const subscription = onCastSessionEvent(({ event }) => {
      if (event === "started" || event === "resumed") finish();
      if (event === "ending") begin();
      if (event !== "ended") return;
      const choice = choiceAtEnding ?? currentPlayChoice();
      const endedAt = stoppedAt.current ?? Date.now();
      finish();
      const video = playing.current;
      playing.current = null;
      const sent = loading.current;
      loading.current = null;
      wait?.abort();
      wait = null;
      const target = remoteTarget();
      // A next TV lost before it played the video sent to it sends the app back to the TV left (utils/cast/switchBack):
      // that video goes with it, from where it was sent. The end can come before the target or after it.
      const failedChange = isSwitchUndecided() || currentSwitchBack() !== null;
      if (sent && (!sent.on || Date.now() <= sent.until || failedChange)) {
        // Not sent yet (a slow server), the video was on its way to the TV of the session that ends.
        const on = sent.on ?? deviceRef.current;
        const onNext = target.state === "connected" && target.target?.id === on;
        // With no target, the video goes back with the way back: stopped, or lost by this phone, there is none, and it
        // goes to no TV chosen later.
        const backOnly = target.state === "none";
        if (isLatestPlayChoice(sent.choice)) {
          // Taken on to another TV, the video is that Change's to undo too (A, B, then C): a way back is none. Heard
          // before the target moved, the end marks the TV it leaves: the carry marks it again on the next one.
          if (!backOnly)
            markSwitchCarried(sent.video.request.itemId, sent.choice);
          void carry(
            sent.video,
            sent.choice,
            endedAt,
            !onNext,
            on,
            backOnly,
            !backOnly,
          );
          return;
        }
        // A Play chosen since won over it: a Change to another TV takes what that Play put there, buffering still
        // (below), its end heard before the target moved too. The video the Play won over stays.
        if (video?.request.itemId === sent.video.request.itemId) return;
      }
      // Read without its TV, the video cannot tell the TV left from the next one.
      if (!video?.deviceId || target.state === "none") return;
      const onLeft =
        target.state === "connected" && target.target?.id === video.deviceId;
      // Heard while the target still reads that TV, the end can be that TV lost: a mark then would make a next TV still
      // loading a Change that failed, and send the app back. The carry marks it once it reaches another TV.
      if (!onLeft) markSwitchCarried(video.request.itemId, choice);
      void carry(
        video,
        choice,
        endedAt,
        !onLeft,
        video.deviceId,
        false,
        onLeft,
      );
    });
    return () => {
      subscription.remove();
      targetSubscription.remove();
      wait?.abort();
    };
  }, [hasApi, userId, serverId, store, noteStatus]);

  return null;
}
