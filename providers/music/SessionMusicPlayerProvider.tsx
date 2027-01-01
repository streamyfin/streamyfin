import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useAtomValue, useStore } from "jotai";
import type React from "react";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useSleepCountdown } from "@/hooks/useSleepCountdown";
import { dismissOutputPicker } from "@/modules/mpv-player/src/cast";
import { getLocalPath } from "@/providers/AudioStorage";
import {
  MusicPlayerContext,
  type MusicPlayerContextType,
  type TrackMediaInfo,
} from "@/providers/music/MusicPlayerContext";
import { useNativePlayer } from "@/providers/NativePlayerProvider";
import { useNetworkStatus } from "@/providers/NetworkStatusProvider";
import { useWebSocketContext } from "@/providers/WebSocketProvider";
import {
  audioSession,
  isPlayingOf,
  onCastRevealed,
} from "@/services/audio/AudioSession";
import { musicContent } from "@/services/audio/musicContent";
import type { SessionEntry } from "@/services/audio/output";
import { watchAudioOutput } from "@/services/audio/outputSwitch";
import { accountKeyFor } from "@/utils/accountKey";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { playerOpensByItselfAtom } from "@/utils/atoms/playerPanel";
import { logAndCaptureError } from "@/utils/log";
import { closeRemotePanel } from "@/utils/player/closeAudioScreen";

/**
 * The music player's contract on the audio session. The session plays, keeps the queue and reports; this maps its snapshot to what
 * the screens already read, and their calls to the session. With a Cast
 * target connected, the session plays on the TV (`watchAudioOutput`), and an
 * output that cannot edit the queue leaves its order as it is.
 */

const NO_ENTRIES: SessionEntry[] = [];

const subscribeSnapshot = (listener: () => void) =>
  audioSession.subscribe(listener);
const getSnapshot = () => audioSession.getSnapshot();
const subscribePosition = (listener: () => void) =>
  audioSession.subscribePosition(listener);
const getPosition = () => audioSession.getPosition();

/** Offline, only what is on the phone plays; the tapped track stays the start if it is. */
const downloadedOnly = (items: BaseItemDto[], index: number) => {
  const start = items[index];
  const kept = items.filter((item) => getLocalPath(item.Id) !== null);
  return {
    items: kept,
    index: Math.max(0, kept.indexOf(start)),
  };
};

/** Where each item of `next` sits in `current`, by identity first, then by id; -1 when it is not there. */
const placesIn = (current: BaseItemDto[], next: BaseItemDto[]) => {
  const used = new Set<number>();
  const take = (index: number) => {
    if (index >= 0) used.add(index);
    return index;
  };
  return next.map((item) => {
    const same = current.findIndex(
      (other, index) => other === item && !used.has(index),
    );
    if (same >= 0) return take(same);
    return take(
      current.findIndex(
        (other, index) => other.Id === item.Id && !used.has(index),
      ),
    );
  });
};

export const SessionMusicPlayerProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { isConnected, serverConnected } = useNetworkStatus();
  const { subscribe } = useWebSocketContext();
  const isOffline = !isConnected || serverConnected === false;
  const snapshot = useSyncExternalStore(subscribeSnapshot, getSnapshot);
  const position = useSyncExternalStore(subscribePosition, getPosition);

  // The session plays for the signed-in account; another one stops it.
  useEffect(() => {
    audioSession.configure(
      api && user?.Id
        ? { api, userId: user.Id, serverId: user.ServerId }
        : null,
    );
  }, [api, user?.Id, user?.ServerId]);

  // Never detached: the music plays on, and keeps its rules, once the screens are gone.
  useEffect(() => musicContent.keepAttached(), []);

  useEffect(() => watchAudioOutput(audioSession), []);

  const store = useStore();
  // The SDK's controls are gone (#2531): the queue a press sent to the TV shows on the audio screen. A queue
  // moved from the output sheet: the sheet goes first, or the screen opens under it.
  useEffect(
    () =>
      onCastRevealed(() => {
        dismissOutputPicker()
          .catch(() => {})
          .then(async () => {
            if (!store.get(playerOpensByItselfAtom)) return;
            // The TV left its film for this queue.
            await closeRemotePanel(store);
            store.set(audioPlayerOpenAtom, true);
          });
      }),
    [store],
  );

  useEffect(() => {
    const unsubscribeGeneral = subscribe("GeneralCommand", (data) =>
      musicContent.handleServerCommand("GeneralCommand", data),
    );
    const unsubscribePlaystate = subscribe("Playstate", (data) =>
      musicContent.handleServerCommand("Playstate", data),
    );
    return () => {
      unsubscribeGeneral();
      unsubscribePlaystate();
    };
  }, [subscribe]);

  // A film left in its picture in picture window (iOS) would sound over the song or the book that starts here,
  // from a page, a headset or the lock screen.
  const { closePictureInPicture } = useNativePlayer();
  const soundsHere = snapshot.output === "phone" && isPlayingOf(snapshot);
  useEffect(() => {
    if (!soundsHere) return;
    closePictureInPicture().catch((error) =>
      logAndCaptureError("The film's window failed to close", error),
    );
  }, [soundsHere, closePictureInPicture]);

  const isMusic = snapshot.kind === "music";
  const queueEdit = snapshot.features.queueEdit;
  const entries = isMusic ? snapshot.entries : NO_ENTRIES;
  const current = entries[snapshot.index] ?? null;
  const media = current ? snapshot.media[current.key] : undefined;
  const loading = entries.find((entry) => entry.key === snapshot.loadingKey);
  const playing = isMusic && isPlayingOf(snapshot);
  const sleepTimer = useSleepCountdown(
    musicContent.sleepTimerOf(snapshot),
    playing,
    musicContent.sleepGeneration(),
    musicContent.elapsedSleepMs,
  );
  // Kept as they are while only the position moves: the queue's lists render from them.
  const queue = useMemo(() => entries.map((entry) => entry.item), [entries]);
  const originalEntries = isMusic ? snapshot.originalEntries : NO_ENTRIES;
  const originalQueue = useMemo(
    () => originalEntries.map((entry) => entry.item),
    [originalEntries],
  );

  const playQueue = useCallback(
    (queue: BaseItemDto[], startIndex = 0): boolean => {
      if (queue.length === 0) return false;
      const { items, index } = isOffline
        ? downloadedOnly(queue, startIndex)
        : { items: queue, index: startIndex };
      if (items.length === 0) {
        console.warn("[MusicPlayer] No downloaded tracks to play offline");
        return false;
      }
      musicContent
        .start(items, { index })
        .catch((error) => logAndCaptureError("Starting music failed", error));
      return true;
    },
    [isOffline],
  );

  const playTrack = useCallback(
    (track: BaseItemDto, queue?: BaseItemDto[]) => {
      const items = queue ?? [track];
      return playQueue(
        items,
        Math.max(
          0,
          items.findIndex((item) => item.Id === track.Id),
        ),
      );
    },
    [playQueue],
  );

  const playChildren = useCallback(
    async (parentId: string, sortBy: "IndexNumber" | "SortName", index = 0) => {
      if (!api || !user?.Id) return;
      const owner = accountKeyFor(store.get(userAtom));
      try {
        const response = await getLibraryApi(api).getItems({
          userId: user.Id,
          parentId,
          sortBy: [sortBy],
          sortOrder: ["Ascending"],
        });
        // Another account signed in while the server answered.
        if (owner !== accountKeyFor(store.get(userAtom))) return;
        const tracks = response.data.Items ?? [];
        if (tracks.length > 0) playQueue(tracks, index);
      } catch (error) {
        logAndCaptureError("Fetching tracks for playback failed", error);
      }
    },
    [api, user?.Id, playQueue, store],
  );

  const reorderQueue = useCallback((next: BaseItemDto[]) => {
    const { entries: now, features } = audioSession.getSnapshot();
    if (!features.queueEdit) return;
    const places = placesIn(
      now.map((entry) => entry.item),
      next,
    );
    if (places.includes(-1) || places.length !== now.length) return;
    // One move per entry out of place, applied in order: each move shifts the
    // entries between, so the place is read again from the live queue.
    const keys = places.map((place) => now[place].key);
    keys.forEach((key, target) => {
      const from = audioSession
        .getSnapshot()
        .entries.findIndex((entry) => entry.key === key);
      if (from !== target) audioSession.move(from, target);
    });
  }, []);

  const clearQueue = useCallback(() => {
    if (!audioSession.getSnapshot().features.queueEdit) return;
    // Everything but the track that plays, before it as after it.
    for (let index = audioSession.getSnapshot().index; index > 0; index--) {
      audioSession.removeAt(0);
    }
    audioSession.clearUpcoming();
  }, []);

  const trackMediaInfoMap = useMemo(() => {
    const map: Record<string, TrackMediaInfo> = {};
    for (const entry of entries) {
      const resolved = snapshot.media[entry.key];
      if (entry.item.Id && resolved)
        map[entry.item.Id] = {
          mediaSource: resolved.mediaSource,
          isTranscoding: resolved.isTranscoding,
        };
    }
    return map;
  }, [entries, snapshot.media]);

  const value = useMemo<MusicPlayerContextType>(
    () => ({
      currentTrack: current?.item ?? null,
      queue,
      originalQueue,
      queueIndex: snapshot.index,
      // Play asked counts while the track loads (D-M5).
      isPlaying: playing,
      isLoading: isMusic && snapshot.loadingKey !== null,
      loadingTrackId: loading?.item.Id ?? null,
      progress: isMusic ? position : 0,
      duration: isMusic ? snapshot.durationSeconds : 0,
      streamUrl: media?.url ?? null,
      playSessionId: media?.playSessionId ?? null,
      repeatMode: snapshot.repeat,
      shuffleEnabled: snapshot.shuffled,
      mediaSource: media?.mediaSource ?? null,
      isTranscoding: media?.isTranscoding ?? false,
      trackMediaInfoMap,
      playTrack,
      playQueue,
      playAlbum: (albumId, index) =>
        void playChildren(albumId, "IndexNumber", index),
      playPlaylist: (playlistId, index) =>
        void playChildren(playlistId, "SortName", index),
      claimPlay: audioSession.claimPlay,
      pause: () => void audioSession.pause(),
      resume: () => void musicContent.play(),
      togglePlayPause: () => void musicContent.toggle(),
      next: () => void musicContent.next(),
      previous: () => void musicContent.previous(),
      seek: (seconds) => void audioSession.seekTo(seconds),
      stop: () => void musicContent.stop(),
      addToQueue: (tracks) =>
        musicContent.addToQueue(Array.isArray(tracks) ? tracks : [tracks]),
      playNext: (tracks) =>
        musicContent.playNext(Array.isArray(tracks) ? tracks : [tracks]),
      removeFromQueue: (index) => {
        if (queueEdit) audioSession.removeAt(index);
      },
      moveInQueue: (from, to) => {
        if (queueEdit) audioSession.move(from, to);
      },
      reorderQueue,
      clearQueue,
      jumpToIndex: (index) => void musicContent.jumpToIndex(index),
      canEditQueue: queueEdit,
      setRepeatMode: musicContent.setRepeat,
      toggleShuffle: () => {
        if (queueEdit) musicContent.setShuffled(!snapshot.shuffled);
      },
      sleepTimer: snapshot.features.sleepTimer ? sleepTimer : null,
      setSleepTimer: (timer) => void musicContent.setSleepTimer(timer),
    }),
    [
      current,
      queue,
      originalQueue,
      playing,
      isMusic,
      queueEdit,
      snapshot,
      loading,
      position,
      media,
      trackMediaInfoMap,
      playTrack,
      playQueue,
      playChildren,
      reorderQueue,
      clearQueue,
      sleepTimer,
    ],
  );

  return (
    <MusicPlayerContext.Provider value={value}>
      {children}
    </MusicPlayerContext.Provider>
  );
};
