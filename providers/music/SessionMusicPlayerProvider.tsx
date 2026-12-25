import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useAtomValue } from "jotai";
import type React from "react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import useRouter from "@/hooks/useAppRouter";
import { dismissOutputPicker } from "@/modules/mpv-player/src/cast";
import { getLocalPath } from "@/providers/AudioStorage";
import {
  MusicPlayerContext,
  type MusicPlayerContextType,
  type TrackMediaInfo,
} from "@/providers/music/MusicPlayerContext";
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
import { apiAtom, userAtom } from "@/utils/atoms/api";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";
import { logAndCaptureError } from "@/utils/log";

/**
 * The music player's contract on the audio session. The session plays, keeps the queue and reports; this maps its snapshot to what
 * the screens already read, and their calls to the session. With a Cast
 * target connected, the session plays on the TV (`watchAudioOutput`), and an
 * output that cannot edit the queue leaves its order as it is.
 */

const NO_ENTRIES: SessionEntry[] = [];

const SLEEP_COUNTDOWN_TICK_MS = 1_000;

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

/**
 * What is left of a duration timer, counted down on screen; the engine keeps
 * the real one, which counts played time only: the countdown stops with the
 * music, and a timer set again (`generation`) starts over.
 */
const useSleepCountdown = (
  timer: SleepTimer,
  playing: boolean,
  generation: number,
): SleepTimer => {
  const [elapsedMs, setElapsedMs] = useState(0);
  const remaining = timer.mode === "duration" ? timer.remainingMs : null;
  // A new timer, even of the same time, starts the count over.
  useEffect(() => {
    setElapsedMs(0);
  }, [generation, remaining]);
  useEffect(() => {
    if (remaining === null || !playing) return;
    // Counted from the clock: in the background the ticks stop, the music not.
    let last = Date.now();
    const interval = setInterval(() => {
      const now = Date.now();
      const step = now - last;
      last = now;
      setElapsedMs((elapsed) => elapsed + step);
    }, SLEEP_COUNTDOWN_TICK_MS);
    return () => clearInterval(interval);
  }, [remaining, playing]);
  if (timer.mode !== "duration") return timer;
  return {
    ...timer,
    remainingMs: Math.max(0, timer.remainingMs - elapsedMs),
  };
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

  const router = useRouter();
  // The SDK's controls are gone (#2531): the queue a press sent to the TV shows in the app's music player. A queue
  // moved from the output sheet: the sheet goes first, or the player opens under it.
  useEffect(
    () =>
      onCastRevealed(() => {
        dismissOutputPicker()
          .catch(() => {})
          .then(() => router.push("/(auth)/now-playing"));
      }),
    [router],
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
  );
  // Kept as they are while only the position moves: the queue's lists render from them.
  const queue = useMemo(() => entries.map((entry) => entry.item), [entries]);
  const originalEntries = isMusic ? snapshot.originalEntries : NO_ENTRIES;
  const originalQueue = useMemo(
    () => originalEntries.map((entry) => entry.item),
    [originalEntries],
  );

  const playQueue = useCallback(
    (queue: BaseItemDto[], startIndex = 0) => {
      if (queue.length === 0) return;
      const { items, index } = isOffline
        ? downloadedOnly(queue, startIndex)
        : { items: queue, index: startIndex };
      if (items.length === 0) {
        console.warn("[MusicPlayer] No downloaded tracks to play offline");
        return;
      }
      musicContent
        .start(items, { index })
        .catch((error) => logAndCaptureError("Starting music failed", error));
    },
    [isOffline],
  );

  const playTrack = useCallback(
    (track: BaseItemDto, queue?: BaseItemDto[]) => {
      const items = queue ?? [track];
      playQueue(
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
      try {
        const response = await getLibraryApi(api).getItems({
          userId: user.Id,
          parentId,
          sortBy: [sortBy],
          sortOrder: ["Ascending"],
        });
        const tracks = response.data.Items ?? [];
        if (tracks.length > 0) playQueue(tracks, index);
      } catch (error) {
        logAndCaptureError("Fetching tracks for playback failed", error);
      }
    },
    [api, user?.Id, playQueue],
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
      pause: () => void audioSession.pause(),
      resume: () => void musicContent.play(),
      togglePlayPause: () => void musicContent.toggle(),
      next: () => void musicContent.next(),
      previous: () => void musicContent.previous(),
      seek: (seconds) => void audioSession.seekTo(seconds),
      stop: () => void musicContent.stop(),
      addToQueue: (tracks) =>
        audioSession.append(Array.isArray(tracks) ? tracks : [tracks]),
      // The TV appends what it is sent at the end of its queue, PlayNext included: so does the queue shown.
      playNext: (tracks) => {
        const list = Array.isArray(tracks) ? tracks : [tracks];
        if (queueEdit) audioSession.insertNext(list);
        else audioSession.append(list);
      },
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
      entries,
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
