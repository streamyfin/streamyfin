import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useStore } from "jotai";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import {
  RECEIVER_ITEM_LOOKUP_TIMEOUT_MS,
  RECEIVER_STATUS_TIMEOUT_MS,
} from "@/constants/Cast";
import { usePlayMedia } from "@/hooks/usePlayMedia";
import {
  castClientFor,
  currentRemoteSession,
  disconnectRemoteTarget,
  onOutputPickerAction,
  type RemoteSession,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";
import { isNativePlayerPresented } from "@/modules/mpv-player/src/NativePlayerPresentation";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { playOn } from "@/services/playOn";
import { playRequestOfDevice } from "@/services/playOn/session";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { remoteForeignAtom, remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import { playRequestFromReceiver } from "@/utils/cast/playRequestFromReceiver";
import { choosePlay, isLatestPlayChoice } from "@/utils/cast/playTarget";
import { getUserItemData } from "@/utils/jellyfin/user-library/getUserItemData";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import type { PlayRequest } from "@/utils/nativePlayer/playRequest";
import { openPlayerScreen } from "@/utils/player/openPlayerScreen";
import { isNotFound } from "@/utils/pluginReads";

type Store = ReturnType<typeof useStore>;
type PlayMedia = ReturnType<typeof usePlayMedia>;

interface ContinueHere {
  store: Store;
  playMedia: PlayMedia;
  /** Whether this device plays for a SyncPlay group now. */
  inGroup: () => boolean;
  /** Tells the user the video could not go on here and plays on where it is. */
  staysThere: () => void;
  /** Tells the user the video stopped there and could not go on here either. */
  stoppedThere: () => void;
}

/** Rejects once `ms` pass without an answer: a hung request neither holds the tap nor stops the receiver much later. */
const within = <T,>(promise: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`No answer within ${ms} ms`)),
      ms,
    );
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/** What the TV said of where it is: null for nothing loaded, no request for media that cannot go on here. */
type TvAnswer =
  | "unanswered"
  | null
  | { request: ReturnType<typeof playRequestFromReceiver> };

interface TvReader {
  /** Asks the TV where it is now. */
  ask(): Promise<TvAnswer>;
  /** Where it is once its item was read; "failed" says nothing new. */
  again(): Promise<TvAnswer | "failed">;
}

const castReader = (session: RemoteSession): TvReader => {
  const client = castClientFor(session);
  // Not answered (a failed request, a timeout, one outlived by a resume): the status is the one held, which falls behind.
  const answerOf = (
    status: Awaited<ReturnType<typeof client.requestMediaStatus>>,
  ): TvAnswer => {
    if (!status) return null;
    return status.fresh === false
      ? "unanswered"
      : { request: playRequestFromReceiver(status) };
  };
  return {
    ask: () =>
      client
        .requestMediaStatus(RECEIVER_STATUS_TIMEOUT_MS)
        .then(answerOf)
        .catch((error) => {
          logAndCaptureError("The receiver's status could not be read", error);
          return "unanswered" as const;
        }),
    // The receiver played on during the lookup: the estimate from the answer just had says where it is now. A resume
    // meanwhile hands the session a new client that holds no status yet: with none held, the receiver is asked again.
    again: () =>
      client
        .getMediaStatus()
        .then(
          (held) =>
            held ?? client.requestMediaStatus(RECEIVER_STATUS_TIMEOUT_MS),
        )
        .then(answerOf)
        .catch(() => "failed" as const),
  };
};

// The server is asked for as long as a receiver is.
const askPlayOn = async (): Promise<TvAnswer> => {
  const played = await within(playOn.ask(), RECEIVER_STATUS_TIMEOUT_MS).catch(
    () => "unanswered" as const,
  );
  if (played === "unanswered" || !played) return played;
  return { request: playRequestOfDevice(played) };
};
const playOnReader: TvReader = { ask: askPlayOn, again: askPlayOn };

/**
 * Stops the receiver, then plays its video here from `from`, unless the tap went stale while the stop took its
 * moment (a later choice, another account, a group joined). Continue here's last step, and the remote player's Play
 * here. Resolves with whether the video plays here, and with nothing when the tap went stale. `itemIsComplete` says
 * `item` was read whole: an item that carries only the version sent is read again by the player.
 */
export const stopAndPlayHere = async (
  { store, playMedia }: { store: Pick<Store, "get">; playMedia: PlayMedia },
  from: Omit<PlayRequest, "offline">,
  item: BaseItemDto,
  goneStale: () => boolean,
  itemIsComplete: boolean,
): Promise<boolean | undefined> => {
  await disconnectRemoteTarget({ stopPlayback: true });
  if (goneStale()) return undefined;
  return playMedia(
    {
      ...from,
      bitrateValue: store.get(effectiveSettingsAtom).defaultBitrate?.value,
      offline: false,
    },
    itemIsComplete ? { item, itemIsComplete } : { item },
  );
};

/**
 * This device chosen while the receiver plays (Continue here). The receiver forgets its item once stopped, so it is
 * asked where it is and its item is looked up first, and it stops last, right before the video goes on here: a tap
 * that cannot go on leaves it playing and says so. An item this server does not know only stops it, and so does
 * audio, whose queue comes back with B4 (the sheet offers it no Continue here), and so does a SyncPlay member's tap.
 * A later play choice, another receiver or another account by then: nothing is stopped or played.
 */
const continueReceiverHere = async (
  { store, playMedia, inGroup, staysThere, stoppedThere }: ContinueHere,
  choice: number,
) => {
  const stopReceiver = () => disconnectRemoteTarget({ stopPlayback: true });
  // No status at all: a receiver whose media just ended answers with none, its session still connected, and the
  // tap only stops it. A suspended or reconnecting one says nothing of what it plays, so it plays on.
  const answeredNone = () => {
    const target = remoteTarget();
    return target.state === "connected" && !target.reconnecting
      ? stopReceiver()
      : staysThere();
  };
  // A member plays the group's video: the tap only stops the receiver, which needs nothing read first.
  if (inGroup()) return stopReceiver();
  const session = currentRemoteSession();
  if (!session) {
    // Ended between the sheet's answer and this one, or the module unavailable: nothing to read or stop.
    writeErrorLog("Continue here dropped: no session on a TV");
    return;
  }
  const api = store.get(apiAtom);
  const user = store.get(userAtom);
  // Signed out with the sheet still up: there is no account to look the item up with.
  if (!api || !user?.Id) return staysThere();
  const userId = user.Id;
  const tapGoneStale = () => {
    const now = store.get(userAtom);
    return (
      !isLatestPlayChoice(choice) ||
      now?.Id !== userId ||
      now?.ServerId !== user.ServerId
    );
  };
  const outdated = () =>
    tapGoneStale() || currentRemoteSession()?.id !== session.id;
  const tv =
    session.castSessionId === null ? playOnReader : castReader(session);
  const answer = await tv.ask();
  if (outdated()) return;
  // Where it is is unknown, so it plays on.
  if (answer === "unanswered") return staysThere();
  if (!answer) return answeredNone();
  const { request } = answer;
  // Nothing of ours to go on with any more (stopped meanwhile, another sender's media): the tap only stops it.
  if (!request) return stopReceiver();
  const item = await within(
    getUserItemData({ api, itemId: request.itemId, userId }),
    RECEIVER_ITEM_LOOKUP_TIMEOUT_MS,
  ).catch((error) => {
    // A tap gone stale by then says nothing, and another server's item only stops the receiver. Any other failure,
    // a lookup that does not answer among them, leaves it playing and is reported.
    if (outdated() || isNotFound(error)) return null;
    staysThere();
    throw error;
  });
  const latest = await tv.again();
  if (outdated()) return;
  if (inGroup() || !item || item.MediaType === "Audio") return stopReceiver();
  // A read that failed says nothing new: it goes on from the answer. Asked again, unanswered or answered with none,
  // it is read as when it is asked first. Media gone by then (ended, stopped) only stops it, and another item is not
  // the one looked up: that one plays on there.
  if (latest === null) return answeredNone();
  if (latest === "unanswered") return staysThere();
  const from = latest === "failed" ? request : latest.request;
  if (!from) return stopReceiver();
  if (from.itemId !== request.itemId) return staysThere();
  // The server stops a Play On device, and can refuse to, which is said there: it plays on, and nothing beside it here.
  const device = playOn.target();
  if (device && !(await playOn.stop(device))) return;
  if (outdated()) return;
  const plays = await stopAndPlayHere(
    { store, playMedia },
    from,
    item,
    () => tapGoneStale() || inGroup(),
    // Read whole just above.
    true,
  );
  // Nothing plays here after all (a native player still presented): the receiver is stopped, so the user is told.
  if (plays === false) stoppedThere();
};

/**
 * Answers the output sheet's actions for the whole app, mounted once: its remote opens the remote player on what the
 * TV plays, and this device chosen while the receiver plays continues the receiver's video here. At the root, its plays go
 * through no screen that could lose the focus meanwhile, and no Cast button holds a player. Renders nothing.
 * Its usePlayMedia holds useAppRouter at the root, which native-bottom-tabs-userouter-conflict warns about: expo-router
 * 57's useRouter is the imperative router (it reads the preview context only), so nothing here follows the
 * navigation state, and a Continue here from the Search tab stays on it.
 */
export function OutputPickerActions() {
  const { t } = useTranslation();
  const store = useStore();
  const playMedia = usePlayMedia();
  const syncPlay = useSyncPlay();
  // Read when the sheet answers: a group joined while it was open (a SyncPlay rejoin) counts then. Set at the
  // commit, so an answer arriving before the passive effects already reads it.
  const latest = useRef({ playMedia, inGroup: syncPlay.enabled, t });
  useLayoutEffect(() => {
    latest.current = { playMedia, inGroup: syncPlay.enabled, t };
  }, [playMedia, syncPlay.enabled, t]);
  // One Continue here at a time: a second tap while one runs would open a second player.
  const continuing = useRef(false);
  // One Remote at a time: a second answer while the first opens would be refused natively and reported.
  const opening = useRef(false);

  useEffect(() => {
    const subscription = onOutputPickerAction((action) => {
      if (action === "remote") {
        const target = remoteTarget().target;
        const api = store.get(apiAtom);
        const userId = store.get(userAtom)?.Id;
        // Nothing to show without a TV or an account.
        if (!target || !api || !userId || opening.current) return;
        const { t } = latest.current;
        // A player is up (the local one in picture in picture): native refuses the remote player over it. The
        // remote one shows the TV already, and the audio one gives way.
        if (isNativePlayerPresented() && !store.get(audioPlayerOpenAtom)) {
          if (store.get(remotePlayAtom) || store.get(remoteForeignAtom)) return;
          Alert.alert(
            t("cast.output.remote"),
            t("cast.output.remote_player_busy"),
          );
          return;
        }
        opening.current = true;
        openPlayerScreen(
          {
            api,
            userId,
            store,
            t,
          },
          { tv: target },
        )
          .then((shown) => {
            // A send of this phone (`sending`) shows on its own screen, already up.
            if (shown !== "nothing") return;
            Alert.alert(
              t("cast.output.remote"),
              t("cast.output.remote_nothing_playing", { name: target.name }),
            );
          })
          .catch((error) => {
            logAndCaptureError("The remote player failed to open", error);
          })
          .finally(() => {
            opening.current = false;
          });
        return;
      }
      // An action this build does not know is left alone.
      if (action !== "playHere" || continuing.current) return;
      continuing.current = true;
      continueReceiverHere(
        {
          store,
          playMedia: (...args) => latest.current.playMedia(...args),
          inGroup: () => latest.current.inGroup,
          staysThere: () =>
            Alert.alert(
              latest.current.t("cast.output.continue_here"),
              latest.current.t("cast.output.continue_here_failed"),
            ),
          stoppedThere: () =>
            Alert.alert(
              latest.current.t("cast.output.continue_here"),
              latest.current.t("cast.output.continue_here_stopped"),
            ),
        },
        choosePlay(),
      )
        .catch((error) => {
          logAndCaptureError(
            "The receiver's video failed to go on here",
            error,
          );
        })
        .finally(() => {
          continuing.current = false;
        });
    });
    return () => subscription.remove();
  }, [store]);

  return null;
}
