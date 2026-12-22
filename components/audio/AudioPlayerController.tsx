import { useAtomValue, useStore } from "jotai";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import useRouter from "@/hooks/useAppRouter";
import { useAudioPlayerPlaylists } from "@/hooks/useAudioPlayerPlaylists";
import { useFavorite } from "@/hooks/useFavorite";
import { useMiniPlayerTint } from "@/hooks/useMiniPlayerTint";
import { useSleepCountdown } from "@/hooks/useSleepCountdown";
import {
  addAudioPlayerListener,
  updateAudioPlayerPosition,
} from "@/modules/mpv-player/src/AudioPlayerPresentation";
import type { AudioPlayerAction } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import { useRemoteTarget } from "@/modules/mpv-player/src/cast";
import { audioStorageEvents, deleteTrack } from "@/providers/AudioStorage";
import { audioSession, isPlayingOf } from "@/services/audio/AudioSession";
import { musicContent } from "@/services/audio/musicContent";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { useSettings } from "@/utils/atoms/settings";
import { PLAYLISTS_LIST_ID } from "@/utils/audioPlayer/audioPlayerList";
import {
  audioMenuCommand,
  type TrackOption,
} from "@/utils/audioPlayer/audioPlayerMenu";
import { createAudioPlayerScreen } from "@/utils/audioPlayer/audioPlayerScreen";
import {
  type AudioPlayerScreenState,
  audioPlayerArtwork,
  buildAudioPlayerConfig,
  LIST_CLOSED,
  NOTHING_OPEN,
  nextRepeat,
} from "@/utils/audioPlayer/buildAudioPlayerConfig";
import { logAndCaptureError } from "@/utils/log";
import {
  downloadTrackPermanently,
  trackAlbumId,
  trackArtistId,
  trackOptionState,
} from "@/utils/music/trackDownloads";

const subscribeSession = (listener: () => void) =>
  audioSession.subscribe(listener);
const getSession = () => audioSession.getSnapshot();

/** The entry of a queue row, by its key; undefined for another list, or a row that left the queue. */
const queueIndexOf = (list: string, id: string): number | undefined => {
  if (list !== "queue") return undefined;
  const index = audioSession
    .getSnapshot()
    .entries.findIndex(({ key }) => key === id);
  return index < 0 ? undefined : index;
};

/** What a press asks of the session; what the screen or the app answers itself is the controller's. */
const runOnSession = (action: AudioPlayerAction): void | Promise<void> => {
  const { features, shuffled, repeat } = audioSession.getSnapshot();
  switch (action.type) {
    case "play":
      return musicContent.play();
    case "pause":
      return audioSession.pause();
    case "next":
      return musicContent.next();
    case "previous":
      return musicContent.previous();
    case "seek":
      return audioSession.seekTo(action.positionSec);
    case "shuffle":
      if (features.queueEdit) musicContent.setShuffled(!shuffled);
      return;
    case "repeat":
      return musicContent.setRepeat(nextRepeat(repeat));
    case "menu": {
      const command = audioMenuCommand(action.id);
      // A speed is a book's, a track's option the controller's.
      if (command?.kind === "sleepTimer")
        return musicContent.setSleepTimer(command.timer);
      return;
    }
    case "listPlay": {
      const index = queueIndexOf(action.list, action.id);
      if (index !== undefined) return musicContent.jumpToIndex(index);
      return;
    }
    case "listMove":
      if (action.list === "queue" && features.queueEdit)
        audioSession.move(action.from, action.to);
      return;
    case "listRemove": {
      const index = queueIndexOf(action.list, action.id);
      if (index !== undefined && features.queueEdit)
        audioSession.removeAt(index);
      return;
    }
    // The controller's own.
    case "favorite":
    case "listOpen":
    case "listClose":
    case "listSubmit":
      return;
    // A book's.
    case "skip":
    case "rate":
    case "bookmark":
      return;
    default:
      action satisfies never;
  }
};

/**
 * Drives the native audio screen: presents it when `audioPlayerOpenAtom` asks
 * for it, keeps it on what the audio session holds, and turns each press into a
 * command of the session. The screen plays nothing and decides nothing. Closing
 * it stops nothing. Mounted once, at the root, off TV; renders nothing.
 */
export function AudioPlayerController() {
  const store = useStore();
  const api = useAtomValue(apiAtom);
  const open = useAtomValue(audioPlayerOpenAtom);
  const { settings } = useSettings();
  const { t } = useTranslation();
  const { target, reconnecting } = useRemoteTarget();
  // Not `useMusicPlayer`: it changes with the position, each second.
  const snapshot = useSyncExternalStore(subscribeSession, getSession);
  const item =
    snapshot.kind === "music"
      ? snapshot.entries[snapshot.index]?.item
      : undefined;
  const { isFavorite = false, toggleFavorite } = useFavorite(
    item ?? { Id: "" },
  );
  const sleepTimer = useSleepCountdown(
    musicContent.sleepTimerOf(snapshot),
    isPlayingOf(snapshot),
    musicContent.sleepGeneration(),
  );
  // Read while the screen is up only: the artwork is larger than the bar's.
  const artwork = useMemo(
    () => (open && api && item ? audioPlayerArtwork(api, item) : null),
    [open, api, item],
  );
  const tint = useMiniPlayerTint(
    artwork?.artworkUri ?? null,
    artwork?.artworkHeaders,
    null,
  );
  const [screenState, setScreenState] = useState(NOTHING_OPEN);
  // Two presses can come before a render: the second reads what the first left.
  const latestState = useRef(NOTHING_OPEN);
  const [state] = useState(() => ({
    get: () => latestState.current,
    // Sent again even when nothing changed: native waits for the answer.
    change: (patch: Partial<AudioPlayerScreenState>) => {
      latestState.current = { ...latestState.current, ...patch };
      setScreenState(latestState.current);
    },
  }));
  const { playlists, ...playlistActions } = useAudioPlayerPlaylists(
    state,
    screenState.list?.id === PLAYLISTS_LIST_ID,
  );
  const [screen] = useState(() =>
    createAudioPlayerScreen(() => store.set(audioPlayerOpenAtom, false)),
  );
  const tvName = target?.name ?? null;

  // Counts what changed in the phone's storage of the track shown.
  const [storageVersion, setStorageVersion] = useState(0);
  const itemId = item?.Id;
  useEffect(() => {
    if (!open) return;
    const reread = (event: { itemId: string }) => {
      if (event.itemId === itemId) setStorageVersion((version) => version + 1);
    };
    audioStorageEvents.on("complete", reread);
    audioStorageEvents.on("error", reread);
    return () => {
      audioStorageEvents.off("complete", reread);
      audioStorageEvents.off("error", reread);
    };
  }, [open, itemId]);
  const trackOptions = useMemo(
    () => (open && item ? trackOptionState(item) : null),
    [open, item, storageVersion],
  );

  // A timer's countdown is a new object at each render.
  const timerKey = JSON.stringify(sleepTimer);
  const config = useMemo(
    () =>
      open && api && trackOptions
        ? buildAudioPlayerConfig({
            snapshot,
            positionSec: audioSession.getPosition(),
            favorite: isFavorite,
            sleepTimer,
            tint,
            tvName,
            reconnecting,
            screen: screenState,
            trackOptions,
            playlists,
            api,
            settings,
            t,
          })
        : null,
    [
      open,
      api,
      snapshot,
      isFavorite,
      timerKey,
      tint,
      tvName,
      reconnecting,
      screenState,
      trackOptions,
      playlists,
      settings,
      t,
    ],
  );

  useEffect(() => {
    // Nothing to show: left wanted, the screen would come up by itself at the
    // next play. A session that changed since this render gets another one.
    if (open && !config && snapshot === audioSession.getSnapshot())
      store.set(audioPlayerOpenAtom, false);
    screen.show(config);
  }, [open, config, snapshot, screen, store]);

  // Straight to native: a state would render this each second.
  useEffect(() => {
    if (!open) return;
    return audioSession.subscribePosition((seconds) => {
      void updateAudioPlayerPosition(
        seconds,
        audioSession.getSnapshot().durationSeconds,
      );
    });
  }, [open]);

  const router = useRouter();
  // Read at the press: set at the commit, so an event before the passive effects reads it.
  const latest = useRef({ toggleFavorite, router, playlistActions });
  useLayoutEffect(() => {
    latest.current = { toggleFavorite, router, playlistActions };
  });

  useEffect(() => {
    const runTrackOption = async (option: TrackOption) => {
      const { entries, index, features } = audioSession.getSnapshot();
      const item = entries[index]?.item;
      if (!item?.Id) return;
      // Out of the player: it closes, and the app goes there.
      const leaveFor = (
        href: Parameters<typeof latest.current.router.push>[0],
      ) => {
        store.set(audioPlayerOpenAtom, false);
        latest.current.router.push(href);
      };
      switch (option) {
        case "playNext":
          // The TV adds at the end whatever it is sent: so does the queue shown.
          if (features.queueEdit) audioSession.insertNext([item]);
          else audioSession.append([item]);
          return;
        case "addToQueue":
          audioSession.append([item]);
          return;
        case "addToPlaylist":
          latest.current.playlistActions.openFor(item);
          return;
        case "download": {
          const api = store.get(apiAtom);
          const userId = store.get(userAtom)?.Id;
          if (!api || !userId) return;
          await downloadTrackPermanently(api, userId, item.Id);
          setStorageVersion((version) => version + 1);
          return;
        }
        case "delete":
          await deleteTrack(item.Id);
          setStorageVersion((version) => version + 1);
          return;
        case "album": {
          const albumId = trackAlbumId(item);
          if (albumId)
            leaveFor({
              pathname: "/music/album/[albumId]",
              params: { albumId },
            });
          return;
        }
        case "artist": {
          const artistId = trackArtistId(item);
          if (artistId)
            leaveFor({
              pathname: "/music/artist/[artistId]",
              params: { artistId },
            });
          return;
        }
        default:
          option satisfies never;
      }
    };
    const run = (action: AudioPlayerAction): void | Promise<void> => {
      switch (action.type) {
        case "favorite":
          return latest.current.toggleFavorite();
        case "listOpen":
          // Out of the name field, back to the playlists.
          if (action.list === PLAYLISTS_LIST_ID && state.get().playlistTrack)
            return state.change({ playlistName: null });
          return state.change({
            ...LIST_CLOSED,
            list: { id: action.list, around: action.around ?? null },
          });
        case "listClose":
          return state.change(LIST_CLOSED);
        case "listSubmit":
          if (action.list === PLAYLISTS_LIST_ID)
            return latest.current.playlistActions.create(action.text);
          return;
        case "listPlay":
          if (action.list === PLAYLISTS_LIST_ID)
            return latest.current.playlistActions.pick(action.id);
          return runOnSession(action);
        case "menu": {
          const command = audioMenuCommand(action.id);
          if (command?.kind === "track") return runTrackOption(command.option);
          return runOnSession(action);
        }
        default:
          return runOnSession(action);
      }
    };
    const subscriptions = [
      addAudioPlayerListener("onAudioPlayerAction", (action) => {
        Promise.resolve(run(action)).catch((error) =>
          logAndCaptureError("A press on the audio player failed", error),
        );
      }),
      addAudioPlayerListener("onTechnicalInfoRequested", () =>
        state.change({ technicalOpen: true }),
      ),
      addAudioPlayerListener("onTechnicalInfoClosed", () =>
        state.change({ technicalOpen: false }),
      ),
      addAudioPlayerListener("onDismiss", () => {
        state.change(NOTHING_OPEN);
        screen.dismissed();
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription?.remove();
      // Android ends the app's screens with their activity while the audio plays on.
      screen.show(null);
      store.set(audioPlayerOpenAtom, false);
    };
  }, [screen, state, store]);

  return null;
}
