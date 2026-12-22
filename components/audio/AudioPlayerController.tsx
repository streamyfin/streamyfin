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
import { useFavorite } from "@/hooks/useFavorite";
import { useMiniPlayerTint } from "@/hooks/useMiniPlayerTint";
import { useSleepCountdown } from "@/hooks/useSleepCountdown";
import {
  addAudioPlayerListener,
  updateAudioPlayerPosition,
} from "@/modules/mpv-player/src/AudioPlayerPresentation";
import type { AudioPlayerAction } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import { useRemoteTarget } from "@/modules/mpv-player/src/cast";
import { audioSession, isPlayingOf } from "@/services/audio/AudioSession";
import { musicContent } from "@/services/audio/musicContent";
import { apiAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { useSettings } from "@/utils/atoms/settings";
import { audioMenuCommand } from "@/utils/audioPlayer/audioPlayerMenu";
import { createAudioPlayerScreen } from "@/utils/audioPlayer/audioPlayerScreen";
import {
  type AudioPlayerScreenState,
  audioPlayerArtwork,
  buildAudioPlayerConfig,
  nextRepeat,
} from "@/utils/audioPlayer/buildAudioPlayerConfig";
import { logAndCaptureError } from "@/utils/log";

const NOTHING_OPEN: AudioPlayerScreenState = {
  list: null,
  technicalOpen: false,
};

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

/** The session's answer to a press, for those that touch neither the screen's own state nor the favorite. */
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
      // A speed is a book's.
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
      return;
    // A book's.
    case "rate":
    case "bookmark":
      return;
    // No list here asks for a name yet.
    case "listSubmit":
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
  const [screen] = useState(() =>
    createAudioPlayerScreen(() => store.set(audioPlayerOpenAtom, false)),
  );
  const tvName = target?.name ?? null;

  // A timer's countdown is a new object at each render.
  const timerKey = JSON.stringify(sleepTimer);
  const config = useMemo(
    () =>
      open && api
        ? buildAudioPlayerConfig({
            snapshot,
            positionSec: audioSession.getPosition(),
            favorite: isFavorite,
            sleepTimer,
            tint,
            tvName,
            reconnecting,
            screen: screenState,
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

  // Read at the press: set at the commit, so an event before the passive effects reads it.
  const toggle = useRef(toggleFavorite);
  useLayoutEffect(() => {
    toggle.current = toggleFavorite;
  }, [toggleFavorite]);

  useEffect(() => {
    const setTechnicalOpen = (technicalOpen: boolean) =>
      setScreenState((state) => ({ ...state, technicalOpen }));
    const subscriptions = [
      addAudioPlayerListener("onAudioPlayerAction", (action) => {
        if (action.type === "favorite") toggle.current();
        // Sent again even when nothing changed: native waits for the answer.
        else if (action.type === "listOpen")
          setScreenState((state) => ({
            ...state,
            list: { id: action.list, around: action.around ?? null },
          }));
        else if (action.type === "listClose")
          setScreenState((state) => ({ ...state, list: null }));
        else
          Promise.resolve(runOnSession(action)).catch((error) =>
            logAndCaptureError("A press on the audio player failed", error),
          );
      }),
      addAudioPlayerListener("onTechnicalInfoRequested", () =>
        setTechnicalOpen(true),
      ),
      addAudioPlayerListener("onTechnicalInfoClosed", () =>
        setTechnicalOpen(false),
      ),
      addAudioPlayerListener("onDismiss", () => {
        setScreenState(NOTHING_OPEN);
        screen.dismissed();
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription?.remove();
      // Android ends the app's screens with their activity while the audio plays on.
      screen.show(null);
      store.set(audioPlayerOpenAtom, false);
    };
  }, [screen, store]);

  return null;
}
