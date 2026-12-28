import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { type ExtractAtomValue, useAtomValue, useStore } from "jotai";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, type AlertButton, AppState } from "react-native";
import { RECEIVER_PLAYBACK_ERROR } from "@/constants/Cast";
import {
  REMOTE_ITEM_REREAD_MS,
  REMOTE_PLAYER_REQUEST_HOLD_MS,
} from "@/constants/RemotePlayer";
import { usePlayMedia } from "@/hooks/usePlayMedia";
import {
  consumePendingRemotePlayerRequest,
  onRemotePlaybackChanged,
  onRemotePlaybackFailed,
  onRemotePlayerRequested,
  type RemotePlaybackState,
  type RemoteTarget,
  remotePlayback,
  setRemoteServer,
  skipOnReceiver,
  useRemoteTarget,
} from "@/modules/mpv-player/src/cast";
import {
  dismissNativePlayer,
  isNativePlayerPresented,
} from "@/modules/mpv-player/src/NativePlayerPresentation";
import {
  addRemotePlayerListener,
  showRemotePlayerFailure,
} from "@/modules/mpv-player/src/RemotePlayerPresentation";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  playerScreenClosedAtom,
  remotePanelUpAtom,
} from "@/utils/atoms/playerPanel";
import { remoteForeignAtom, remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { effectiveSettingsAtom, useSettings } from "@/utils/atoms/settings";
import { receiverNameFor } from "@/utils/cast/jellyfinReceiver";
import {
  choosePlay,
  currentPlayChoice,
  isLatestPlayChoice,
} from "@/utils/cast/playTarget";
import { remoteErrorMessage } from "@/utils/cast/receiverLoadErrorMessage";
import { getDefaultPlaySettings } from "@/utils/jellyfin/getDefaultPlaySettings";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { onAppForeground } from "@/utils/onAppForeground";
import { openPlayerScreen } from "@/utils/player/openPlayerScreen";
import { mediaSourceOf } from "@/utils/remotePlayer/buildRemotePlayerConfig";
import {
  followForeignMedia,
  followRemoteItem,
} from "@/utils/remotePlayer/followRemoteItem";
import { showWhatTheTvPlays } from "@/utils/remotePlayer/openRemotePlayer";
import {
  followOnRemote,
  forgetRemotePlay,
  playOnRemote,
} from "@/utils/remotePlayer/playOnRemote";
import { INITIAL_REMOTE_AUTO_SUBTITLE } from "@/utils/remotePlayer/remoteAutoSubtitle";
import {
  episodeAfter,
  episodeBefore,
} from "@/utils/remotePlayer/remoteEpisodes";
import { moveRemoteScreen } from "@/utils/remotePlayer/remotePlayerScreen";
import { remoteSubtitleSearch } from "@/utils/remotePlayer/remoteSubtitleSearch";
import { remoteTechnicalInfoPanel } from "@/utils/remotePlayer/remoteTechnicalInfoPanel";
import {
  changeRemoteQuality,
  chooseRemoteTrack,
  followRemoteMute,
  followRemoteTracks,
  tvPlaysItem,
} from "@/utils/remotePlayer/remoteTracks";
import { seriesEpisodes } from "@/utils/remotePlayer/seriesEpisodes";
import { secondsToTicks } from "@/utils/time";
import { stopAndPlayHere } from "./OutputPickerActions";

type HeldPlay = NonNullable<ExtractAtomValue<typeof remotePlayAtom>>;

/** The play a remote player showed when it closed, with what makes a later failure of the TV on it news. */
interface ClosedPlay {
  held: HeldPlay;
  choice: number;
  userId: string | undefined;
  receiverName: string;
}

/**
 * Gives native the current account's server, which the remote engine plays from and names in every
 * message, and takes it back at sign out: without a server the engine goes, sending nothing to the TV.
 * While a remote player is up it answers its events: Play here goes on on the phone, an error of the
 * receiver after the load is said on the screen, previous, next and a pick in the episode list send that episode
 * from its start with its own bounded list, the TV going on in the list it got is shown in place, Continue at the end
 * of that list sends what comes after it, and closing it sends nothing. The TV failing afterwards on the play it
 * closed on is said in an alert offering Play here, as develop's notice did. It also opens the remote player native
 * asks for: the Cast notification, the local player's Remote.
 * Mounted once, at the root, off TV; renders nothing.
 */
export function RemotePlayerController() {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  // The receiver names its Jellyfin device from each message: the TV's name goes with the server. It comes from
  // the hub's target, which a suspended session keeps; the JS session goes null there, and a server without the
  // name would make native drop the engine an open remote screen holds.
  const { target, muted } = useRemoteTarget();
  const receiverName = receiverNameFor(
    target?.kind === "cast"
      ? { friendlyName: target.name, deviceId: target.id }
      : null,
  );
  // Its own id goes with it: the receiver makes its DeviceId from it, so two TVs with one name stay two devices.
  const receiverId = target?.kind === "cast" ? target.id : undefined;
  const serverAddress = api?.basePath;
  const accessToken = api?.accessToken;
  const userId = user?.Id;
  const { t } = useTranslation();
  const store = useStore();
  const playMedia = usePlayMedia();
  const syncPlay = useSyncPlay();
  const { updateSettings } = useSettings();
  // Read when the screen asks: set at the commit, so an event arriving before the passive effects reads it.
  const castTarget = target?.kind === "cast" ? target : null;
  const latest = useRef({
    playMedia,
    inGroup: syncPlay.enabled,
    t,
    castTarget,
    updateSettings,
  });
  useLayoutEffect(() => {
    latest.current = {
      playMedia,
      inGroup: syncPlay.enabled,
      t,
      castTarget,
      updateSettings,
    };
  }, [playMedia, syncPlay.enabled, t, castTarget, updateSettings]);

  // On each write of the held play (a send the TV took, a new item, the TV reporting another track) and each mute
  // change: the TV's tracks, then subtitles while it is muted. Subscribed again with the mute it reads.
  const autoSubtitle = useRef(INITIAL_REMOTE_AUTO_SUBTITLE);
  useEffect(() => {
    // Whether the TV plays the held play's item, as of the last report or write of the play.
    let playsHeld = false;
    const evaluate = () => {
      const playback = remotePlayback();
      playsHeld = tvPlaysItem(
        playback,
        store.get(remotePlayAtom)?.play.item.Id,
      );
      // The tracks the TV reported while the play was on its way are read once it took it: no report follows.
      followRemoteTracks(
        { store, t: latest.current.t },
        playback,
        latest.current.castTarget,
      ).catch((error) => {
        logAndCaptureError("Following the TV's tracks failed", error);
      });
      followRemoteMute(
        { store, t: latest.current.t },
        autoSubtitle,
        latest.current.castTarget,
        muted,
        playback,
      ).catch((error) => {
        logAndCaptureError(
          "Turning subtitles on for the muted TV failed",
          error,
        );
      });
    };
    evaluate();
    // Playing a stopped item again writes no play, nor does the TV reaching the item the screen followed it to: the TV
    // starting to play the held item is when a mute it missed applies. Not as it loads: a replay reloads while the
    // receiver is idle, and native drops a track then.
    const playback = onRemotePlaybackChanged((state) => {
      const played = playsHeld;
      playsHeld = tvPlaysItem(state, store.get(remotePlayAtom)?.play.item.Id);
      if (playsHeld && !played) evaluate();
    });
    const unsubscribe = store.sub(remotePlayAtom, evaluate);
    return () => {
      playback.remove();
      unsubscribe();
    };
  }, [store, muted]);

  useEffect(() => {
    if (!serverAddress || !accessToken || !userId) {
      void setRemoteServer(null);
      return;
    }
    void setRemoteServer({
      serverAddress,
      accessToken,
      userId,
      ...(receiverName ? { receiverName } : {}),
      ...(receiverId ? { receiverId } : {}),
    });
  }, [serverAddress, accessToken, userId, receiverName, receiverId]);

  // Asked from native (the Cast notification, the local player's Remote, that player gone): the screen on what the
  // TV plays, as Remote does. The app started from the notification resumes the TV's session after mounting: the
  // request is taken at once, TV or not, then waits here until the TV and the account are there and the TV says what
  // it plays (the hub names the TV while the session resumes). Its wait counts from the request: one made as the
  // session dropped lapses rather than open the remote player at a connection much later.
  const castTargetId = castTarget?.id;
  const openingRequested = useRef(false);
  const wantedSince = useRef<number | undefined>(undefined);
  useEffect(() => {
    const note = () => {
      // Taken even while one opens: a second tap on the notification opens nothing later. Dated from when native
      // took it: one kept while no JS listened has waited already.
      const age = consumePendingRemotePlayerRequest();
      if (age !== null && !openingRequested.current)
        wantedSince.current = Date.now() - age;
    };
    note();
    // Subscribed before the TV's effect below: a request is noted before it is read.
    const subscription = onRemotePlayerRequested(note);
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!castTargetId || !userId) return;
    const take = () => {
      const remote = latest.current.castTarget;
      const api = store.get(apiAtom);
      const user = store.get(userAtom)?.Id;
      const since = wantedSince.current;
      if (since === undefined || openingRequested.current) return;
      // Read on each report, not timed: JS timers do not run while Android has the app in the background.
      if (Date.now() - since > REMOTE_PLAYER_REQUEST_HOLD_MS) {
        wantedSince.current = undefined;
        return;
      }
      const playing = remotePlayback();
      if (
        !playing.connected ||
        playing.reconnecting ||
        playing.phase === "none"
      )
        return;
      wantedSince.current = undefined;
      // A player is up: native refuses another over it. The local one stays (the notification tapped over it, its
      // own Remote closes it first), the remote one shows the TV already; the request is dropped. The audio one may
      // show the phone's music: it gives way.
      if (isNativePlayerPresented() && !store.get(audioPlayerOpenAtom)) return;
      if (!remote || !api || !user) return;
      openingRequested.current = true;
      openPlayerScreen(
        {
          api,
          userId: user,
          store,
          t: latest.current.t,
        },
        { tv: remote },
      )
        .catch((error) => {
          logAndCaptureError("The remote player failed to open", error);
        })
        .finally(() => {
          openingRequested.current = false;
        });
    };
    take();
    const subscriptions = [
      onRemotePlayerRequested(take),
      onRemotePlaybackChanged(take),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [store, castTargetId, userId]);

  useEffect(() => {
    // Lets the TV go and plays `held` on the phone, unless it went stale meanwhile.
    const continueHere = (
      held: HeldPlay,
      positionSec: number,
      goneStale: () => boolean,
    ) => {
      const { play } = held;
      return stopAndPlayHere(
        { store, playMedia: (...args) => latest.current.playMedia(...args) },
        {
          itemId: play.item.Id ?? "",
          mediaSourceId: play.mediaSourceId,
          audioIndex: play.audioIndex,
          subtitleIndex: play.subtitleIndex,
          // A send the TV never started has no TV position: the phone starts where the send asked.
          playbackPositionTicks: held.loaded
            ? secondsToTicks(positionSec)
            : play.positionTicks,
        },
        play.item,
        goneStale,
        // The play's item can carry only the version sent (an item page's choice).
        false,
      );
    };
    const playHere = async (positionSec: number) => {
      const held = store.get(remotePlayAtom);
      if (!held) return;
      store.set(remotePlayAtom, null);
      // One player presented at a time: the remote screen goes before the local one opens.
      await dismissNativePlayer();
      const user = store.get(userAtom);
      await continueHere(
        held,
        positionSec,
        () => latest.current.inGroup || store.get(userAtom)?.Id !== user?.Id,
      );
    };
    // The play the screen showed when it closed: native says a failure of the TV to JS alone once no screen is up.
    let closed: ClosedPlay | null = null;
    // A failure that came while the app was away: an alert asked for then is lost on Android.
    let waiting: { closed: ClosedPlay; positionSec: number } | null = null;
    // Played here or elsewhere since, or another account: the TV's failure is old news.
    const outdated = (play: ClosedPlay) =>
      !isLatestPlayChoice(play.choice) ||
      store.get(userAtom)?.Id !== play.userId;
    const tellFailure = (play: ClosedPlay, positionSec: number) => {
      if (outdated(play)) return;
      const { t, inGroup } = latest.current;
      const { item } = play.held.play;
      // A member plays the group's video, and audio goes on in the music player.
      const canPlayHere = !inGroup && item.MediaType !== "Audio";
      const failed = t("cast.output.receiver_failed", { title: item.Name });
      const buttons: AlertButton[] = [
        { text: t("common.ok"), style: "cancel" },
      ];
      if (canPlayHere) {
        buttons.push({
          text: t("player.play_here"),
          onPress: () => {
            // The alert stays up meanwhile: weighed again, and a group joined since only plays the group's video.
            const goneStale = () => outdated(play) || latest.current.inGroup;
            if (goneStale()) return;
            continueHere(play.held, positionSec, goneStale).catch((error) => {
              logAndCaptureError(
                "The video the TV failed on did not play here",
                error,
              );
            });
          },
        });
      }
      Alert.alert(
        t("cast.output.receiver_failed_title", { name: play.receiverName }),
        canPlayHere
          ? `${failed} ${t("cast.output.receiver_failed_play_here")}`
          : failed,
        buttons,
      );
    };
    const stopWaiting = onAppForeground(() => {
      const failure = waiting;
      waiting = null;
      if (failure) tellFailure(failure.closed, failure.positionSec);
    });
    // An episode from its start, with the tracks the TV plays carried as the local player carries them to its next
    // one, else the play settings' (the language remembered for the series).
    const sendEpisode = async (itemId: string, remote: RemoteTarget) => {
      const api = store.get(apiAtom);
      const userId = store.get(userAtom)?.Id;
      if (!api || !userId) return;
      const choice = choosePlay();
      const { data: item } = await getLibraryApi(api).getItem({
        itemId,
        userId,
      });
      // Read once the item is here: the TV's tracks as they are now.
      const held = store.get(remotePlayAtom)?.play;
      const heldSource = held ? mediaSourceOf(held) : null;
      const { mediaSource, audioIndex, subtitleIndex } = getDefaultPlaySettings(
        item,
        store.get(effectiveSettingsAtom),
        held && heldSource
          ? {
              indexes: {
                audioIndex: held.audioIndex,
                subtitleIndex: held.subtitleIndex,
              },
              source: heldSource,
            }
          : undefined,
      );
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
          positionTicks: 0,
          mediaSourceId: mediaSource?.Id ?? undefined,
          audioIndex,
          subtitleIndex,
        },
        remote,
        () => !isLatestPlayChoice(choice) || store.get(userAtom)?.Id !== userId,
      );
      if (result.status === "failed") {
        writeErrorLog("The remote player could not take the episode", result);
      }
    };
    // The episode next to the one the TV plays, read from the TV and not from the screen. A list that is not a series
    // moves inside the receiver's queue.
    const move = async (direction: "next" | "previous") => {
      const remote = latest.current.castTarget;
      const api = store.get(apiAtom);
      const userId = store.get(userAtom)?.Id;
      const sent = store.get(remotePlayAtom)?.play.item;
      if (!remote || !api || !userId) return;
      if (sent?.Type !== "Episode" || !sent.SeriesId) {
        await skipOnReceiver(direction);
        return;
      }
      const episodes = await seriesEpisodes(api, userId, sent.SeriesId);
      // Once an item ended the TV holds none: the held play is the episode the screen followed to that end.
      const current = remotePlayback().itemId ?? sent.Id ?? null;
      const wanted =
        direction === "next"
          ? episodeAfter(episodes, current)
          : episodeBefore(episodes, current);
      if (wanted) await sendEpisode(wanted.id, remote);
    };
    const moveOrLog = (direction: "next" | "previous") => {
      move(direction).catch((error) => {
        logAndCaptureError("Moving between episodes on the TV failed", error);
      });
    };
    // The list played out: the TV holds no item to move on from, the next up is what came after the list.
    const continueNextUp = () => {
      const nextUpId = store.get(remotePlayAtom)?.list?.nextUpId;
      const remote = latest.current.castTarget;
      if (!nextUpId || !remote) return;
      sendEpisode(nextUpId, remote).catch((error) => {
        logAndCaptureError("Sending the next episode to the TV failed", error);
      });
    };
    // What is being read for the screen: the states the TV sends meanwhile do not read it again.
    let following: string | null = null;
    const track = (key: string, work: Promise<void>, failure: string) => {
      following = key;
      work
        .catch((error) => logAndCaptureError(failure, error))
        .finally(() => {
          if (following === key) following = null;
        });
    };
    // Media the phone did not send: the screen is rebuilt from what this server says of it, never patched.
    const follow = (state: RemotePlaybackState) => {
      const held = store.get(remotePlayAtom);
      const foreign = store.get(remoteForeignAtom);
      const remote = latest.current.castTarget;
      const api = store.get(apiAtom);
      const userId = store.get(userAtom)?.Id;
      if (!remote || !api || !userId) return;
      const deps = { api, userId, store, t: latest.current.t };
      let followed: "same" | "sent" | "other";
      if (held?.loaded && held.list) {
        followed = followRemoteItem(
          held.play.item.Id ?? null,
          state,
          held.list.itemIds,
        );
      } else if (foreign) {
        followed = followForeignMedia(foreign, state);
      } else {
        return;
      }
      if (followed === "same") return;
      const key =
        state.itemId ?? `foreign:${state.title ?? ""}:${state.imageUrl ?? ""}`;
      if (key === following) return;
      if (followed === "sent" && state.itemId) {
        track(
          key,
          followOnRemote(deps, state.itemId, remote, state),
          "Following the TV through the list failed",
        );
        return;
      }
      track(
        key,
        showWhatTheTvPlays(
          {
            ...deps,
            // The app's music player shows music, not this screen.
            onMusic: async () => {
              store.set(remotePlayAtom, null);
              store.set(remoteForeignAtom, null);
              await dismissNativePlayer();
            },
          },
          remote,
          state,
        ).then(() => undefined),
        "Following what the TV plays failed",
      );
    };
    // Shown reduced because the server could not be asked about the item: read again a while later, while it shows.
    let reread: ReturnType<typeof setTimeout> | undefined;
    const readAgainLater = () => {
      clearTimeout(reread);
      reread = undefined;
      if (!store.get(remoteForeignAtom)?.unread) return;
      reread = setTimeout(
        () => follow(remotePlayback()),
        REMOTE_ITEM_REREAD_MS,
      );
    };
    const technicalInfo = remoteTechnicalInfoPanel({
      store,
      t: () => latest.current.t,
      target: () => latest.current.castTarget,
    });
    const subtitleSearch = remoteSubtitleSearch({
      store,
      t: () => latest.current.t,
      target: () => latest.current.castTarget,
    });
    // No screen holds the play any more: the TV failing on it later is said in an alert.
    const letGo = () => {
      const held = store.get(remotePlayAtom);
      closed = held
        ? {
            held,
            choice: currentPlayChoice(),
            userId: store.get(userAtom)?.Id,
            receiverName: latest.current.castTarget?.name ?? "",
          }
        : null;
      forgetRemotePlay(store);
    };
    const stopWatchingSends = store.sub(remotePlayAtom, () => {
      if (store.get(remotePlayAtom)?.noScreen) letGo();
    });
    const subscriptions = [
      addRemotePlayerListener("onSubtitleSearchRequested", ({ language }) => {
        subtitleSearch.search(language).catch((error) => {
          logAndCaptureError("Searching subtitles for the TV failed", error);
        });
      }),
      addRemotePlayerListener("onSubtitleDownloadRequested", ({ resultId }) => {
        subtitleSearch.download(resultId).catch((error) => {
          logAndCaptureError("Downloading a subtitle for the TV failed", error);
        });
      }),
      addRemotePlayerListener("onTechnicalInfoRequested", technicalInfo.open),
      addRemotePlayerListener("onTechnicalInfoClosed", technicalInfo.close),
      addRemotePlayerListener("onNextEpisodeRequested", ({ reason }) =>
        reason === "nextUp" ? continueNextUp() : moveOrLog("next"),
      ),
      addRemotePlayerListener("onPreviousEpisodeRequested", () =>
        moveOrLog("previous"),
      ),
      addRemotePlayerListener("onEpisodeSelected", ({ itemId }) => {
        const remote = latest.current.castTarget;
        if (!remote) return;
        sendEpisode(itemId, remote).catch((error) => {
          logAndCaptureError(
            "Sending the episode picked to the TV failed",
            error,
          );
        });
      }),
      addRemotePlayerListener(
        "onTrackSelectionRequested",
        ({ kind, jellyfinIndex }) => {
          chooseRemoteTrack(
            { store, t: latest.current.t },
            kind,
            jellyfinIndex,
          ).catch((error) => {
            logAndCaptureError("Choosing a track on the TV failed", error);
          });
        },
      ),
      addRemotePlayerListener("onQualitySelected", ({ bitrateValue }) => {
        const remote = latest.current.castTarget;
        const api = store.get(apiAtom);
        const userId = store.get(userAtom)?.Id;
        if (!remote || !api?.accessToken || !userId) return;
        const receiverName = receiverNameFor({
          friendlyName: remote.name,
          deviceId: remote.id,
        });
        changeRemoteQuality(
          {
            store,
            t: latest.current.t,
            api,
            server: {
              serverAddress: api.basePath,
              accessToken: api.accessToken,
              userId,
              ...(receiverName ? { receiverName } : {}),
              ...(remote.id ? { receiverId: remote.id } : {}),
            },
            updateSettings: latest.current.updateSettings,
          },
          remote,
          bitrateValue,
        ).catch((error) => {
          logAndCaptureError("Changing the quality on the TV failed", error);
        });
      }),
      addRemotePlayerListener("onPlayHereRequested", ({ positionSec }) => {
        playHere(positionSec).catch((error) => {
          logAndCaptureError("Play here from the remote player failed", error);
        });
      }),
      addRemotePlayerListener("onError", ({ error, failureMark }) => {
        void showRemotePlayerFailure({
          message: remoteErrorMessage(latest.current.t, error),
          // Native drops it once the TV loaded or played again since the error.
          mark: failureMark,
          // Play here needs the play the screen shows, which a screen opened elsewhere has none of, and a SyncPlay
          // member's phone plays what the group plays.
          canPlayHere:
            store.get(remotePlayAtom) !== null && !latest.current.inGroup,
        });
      }),
      addRemotePlayerListener("onPlaceRequested", ({ place }) => {
        moveRemoteScreen(store, place).catch((error) => {
          logAndCaptureError("The remote player did not move", error);
        });
      }),
      addRemotePlayerListener("onDismiss", ({ reason }) => {
        store.set(playerScreenClosedAtom, reason);
        store.set(remotePanelUpAtom, false);
        technicalInfo.close();
        subtitleSearch.close();
        letGo();
      }),
      // The TV on another item, on another sender's media, or the session gone: the closed play is over.
      onRemotePlaybackChanged((state) => {
        const itemId = closed?.held.play.item.Id;
        if (
          !state.connected ||
          state.foreign ||
          (state.itemId !== null && state.itemId !== itemId)
        )
          closed = null;
      }),
      onRemotePlaybackFailed(({ error, state }) => {
        const play = closed;
        // iOS's SDK drops the media from the status the TV stops on: a failure naming no item is the play's. A refused
        // queue window, reload or seek leaves the TV playing: only its stop on a playback error is said, as develop did.
        if (
          !play ||
          error !== RECEIVER_PLAYBACK_ERROR ||
          state.foreign ||
          (state.itemId !== null && state.itemId !== play.held.play.item.Id)
        )
          return;
        // Said once.
        closed = null;
        writeErrorLog(
          "The TV stopped on an error after the remote player closed",
          {
            itemId: play.held.play.item.Id,
            error,
          },
        );
        if (AppState.currentState === "active")
          tellFailure(play, state.positionSec);
        else waiting = { closed: play, positionSec: state.positionSec };
      }),
      onRemotePlaybackChanged((state) => {
        followRemoteTracks(
          { store, t: latest.current.t },
          state,
          latest.current.castTarget,
        ).catch((error) => {
          logAndCaptureError("Following the TV's tracks failed", error);
        });
      }),
      onRemotePlaybackChanged(follow),
    ];
    const unsubscribeForeign = store.sub(remoteForeignAtom, readAgainLater);
    return () => {
      technicalInfo.close();
      subtitleSearch.close();
      store.set(remotePanelUpAtom, false);
      unsubscribeForeign();
      clearTimeout(reread);
      stopWaiting();
      stopWatchingSends();
      for (const subscription of subscriptions) subscription?.remove();
    };
  }, [store]);

  return null;
}
