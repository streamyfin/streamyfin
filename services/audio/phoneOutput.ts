import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { AUDIO_PHONE_RATE_RANGE } from "@/constants/Audio";
import type {
  AudioEngineTrack,
  AudioSubscription,
} from "@/modules/mpv-player/src/audio/Audio.types";
import {
  addAudioListener,
  audioLoad,
  audioPause,
  audioPlay,
  audioSeekTo,
  audioSetNext,
  audioSetNowPlaying,
  audioSetRate,
  audioSetRemoteControls,
  audioSetSleepTimer,
  audioSetStopAt,
  audioSetVolume,
  audioStop,
} from "@/modules/mpv-player/src/audio/audio";
import type { AudioOutput, OutputEvent, SessionEntry } from "./output";

export interface ResolvedTrack {
  track: AudioEngineTrack;
  playSessionId: string | null;
  mediaSource: MediaSourceInfo | null;
  isTranscoding: boolean;
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * The phone's own engine as an output. It holds only what the engine holds:
 * the current track and the next one.
 *
 * Every arming gets an engine track id of its own (`<key>#<n>`): the same entry
 * armed again (repeat one, a replay) must never be mistaken for the one that
 * just ended. Events come back in entry keys; an id the output no longer
 * knows is a late event of a track already replaced, and is dropped.
 */
export const createPhoneOutput = (deps: {
  resolve: (
    entry: SessionEntry,
    options: { skipLocalCopy: boolean; slot: "current" | "next" },
  ) => Promise<ResolvedTrack>;
}): AudioOutput => {
  const listeners = new Set<(event: OutputEvent) => void>();
  const keyOfTrack = new Map<string, string>();
  let armings = 0;
  // Each start and each upcoming list supersedes the ones before it.
  let startGeneration = 0;
  let upcomingGeneration = 0;
  // The upcoming list to arm once the start that loads the current track is
  // done: a list given meanwhile replaces the one the start came with.
  let startLoading = false;
  let latestUpcoming: SessionEntry[] = [];
  // While the current track resolves the engine still holds the one before: a
  // play, a seek, a speed or a volume asked meanwhile goes with the load. Once the load
  // is sent, the engine takes what follows in order.
  let resolvingCurrent = false;
  let playOnLoad = true;
  let seekOnLoad: number | null = null;
  let rateOnLoad = 1;
  let volumeOnLoad: number | null = null;
  // The engine id of the armed next track, which tells its errors from the
  // current track's.
  let nextTrackId: string | null = null;
  let engineSubscriptions: AudioSubscription[] = [];

  const emit = (event: OutputEvent) => {
    for (const listener of [...listeners]) listener(event);
  };

  /** Resolves an entry and announces it, before the engine gets it. */
  const resolveFor = async (
    entry: SessionEntry,
    slot: "current" | "next",
    isCurrent: () => boolean,
    skipLocalCopy = false,
  ): Promise<AudioEngineTrack | null> => {
    let resolved: ResolvedTrack;
    try {
      resolved = await deps.resolve(entry, { skipLocalCopy, slot });
    } catch (error) {
      if (isCurrent()) {
        emit({
          type: "error",
          key: entry.key,
          slot,
          message: messageOf(error),
        });
      }
      return null;
    }
    if (!isCurrent()) return null;
    armings += 1;
    const trackId = `${entry.key}#${armings}`;
    keyOfTrack.set(trackId, entry.key);
    emit({
      type: "resolved",
      key: entry.key,
      playSessionId: resolved.playSessionId,
      mediaSource: resolved.mediaSource,
      isTranscoding: resolved.isTranscoding,
      url: resolved.track.url,
    });
    return { ...resolved.track, id: trackId };
  };

  const armNext = async (upcoming: SessionEntry[]) => {
    upcomingGeneration += 1;
    const generation = upcomingGeneration;
    const [next] = upcoming;
    const armedKey = nextTrackId === null ? null : keyOfTrack.get(nextTrackId);
    // Another entry comes next: the one armed leaves the slot at once, or the
    // engine would advance to it while the new one resolves.
    if (!next || (armedKey !== null && armedKey !== next.key)) {
      nextTrackId = null;
      await audioSetNext(null);
    }
    if (!next) return;
    const isCurrent = () => generation === upcomingGeneration;
    const track = await resolveFor(next, "next", isCurrent);
    // Asked again: what heard the announcement may have stopped the output.
    if (!track || !isCurrent()) return;
    nextTrackId = track.id;
    await audioSetNext(track);
  };

  const keyOf = (trackId: string | null) =>
    trackId === null ? null : (keyOfTrack.get(trackId) ?? undefined);

  const listenToEngine = () => {
    engineSubscriptions = [
      addAudioListener("onAudioState", (event) => {
        const key = keyOf(event.trackId);
        if (key === undefined) return;
        emit({
          type: "state",
          key,
          state: event.state,
          playWhenReady: event.playWhenReady,
          positionSeconds: event.positionSeconds,
          durationSeconds: event.durationSeconds,
          cause: event.cause,
        });
      }),
      addAudioListener("onAudioProgress", (event) => {
        const key = keyOf(event.trackId);
        if (!key) return;
        emit({
          type: "progress",
          key,
          positionSeconds: event.positionSeconds,
          durationSeconds: event.durationSeconds,
        });
      }),
      addAudioListener("onAudioSeeked", (event) => {
        const key = keyOf(event.trackId);
        if (!key) return;
        emit({ type: "seeked", key, positionSeconds: event.positionSeconds });
      }),
      addAudioListener("onAudioAdvanced", (event) => {
        const fromKey = keyOf(event.fromTrackId);
        const toKey = keyOf(event.toTrackId);
        if (!fromKey || !toKey) return;
        // The track left plays no more: its id can go.
        keyOfTrack.delete(event.fromTrackId);
        nextTrackId = null;
        emit({
          type: "advanced",
          fromKey,
          fromPositionSeconds: event.fromPositionSeconds,
          toKey,
        });
      }),
      addAudioListener("onAudioEnded", (event) => {
        const key = keyOf(event.trackId);
        if (!key) return;
        emit({ type: "ended", key, positionSeconds: event.positionSeconds });
      }),
      addAudioListener("onAudioRemoteRequest", (event) => {
        emit({ type: "remoteRequest", request: event.request });
      }),
      addAudioListener("onAudioSleepTimer", (event) => {
        emit({
          type: "sleepTimer",
          reason: event.reason,
          positionSeconds: event.positionSeconds,
        });
      }),
      addAudioListener("onAudioError", (event) => {
        const key = keyOf(event.trackId);
        if (key === undefined) return;
        const slot =
          event.trackId !== null && event.trackId === nextTrackId
            ? "next"
            : "current";
        emit({ type: "error", key, slot, message: event.message });
      }),
    ];
  };

  return {
    id: "phone",
    reportsItself: false,
    features: () => ({
      rate: {
        min: AUDIO_PHONE_RATE_RANGE.min,
        max: AUDIO_PHONE_RATE_RANGE.max,
      },
      queueEdit: true,
      sleepTimer: true,
    }),
    async start(request) {
      startGeneration += 1;
      const generation = startGeneration;
      // A new current track: every id armed before belongs to the past.
      keyOfTrack.clear();
      nextTrackId = null;
      upcomingGeneration += 1;
      latestUpcoming = request.upcoming;
      startLoading = true;
      resolvingCurrent = true;
      playOnLoad = request.play;
      seekOnLoad = null;
      rateOnLoad = request.rate;
      volumeOnLoad = null;
      const isCurrent = () => generation === startGeneration;
      try {
        const track = await resolveFor(
          request.current,
          "current",
          isCurrent,
          request.skipLocalCopy,
        );
        if (!track || !isCurrent()) return;
        resolvingCurrent = false;
        // A load clears the engine's next slot: the next is armed after it.
        // It also drops what the lock screen was told, so the track carries it.
        await audioLoad(
          {
            ...track,
            ...request.nowPlaying?.(),
            volume: volumeOnLoad ?? track.volume,
          },
          {
            startSeconds: seekOnLoad ?? request.startSeconds,
            play: playOnLoad,
            rate: rateOnLoad,
          },
        );
        if (!isCurrent()) return;
      } finally {
        if (isCurrent()) {
          startLoading = false;
          resolvingCurrent = false;
        }
      }
      // Not waited on: the next track can wait for its copy on the phone.
      void armNext(latestUpcoming).catch(() => {});
    },
    async setUpcoming(upcoming) {
      latestUpcoming = upcoming;
      if (startLoading) {
        // The start under way arms it once its track is loaded.
        upcomingGeneration += 1;
        return;
      }
      await armNext(upcoming);
    },
    play() {
      playOnLoad = true;
      // Playing the track before would be heard until the load replaces it.
      if (resolvingCurrent) return Promise.resolve();
      return audioPlay();
    },
    pause() {
      playOnLoad = false;
      return audioPause();
    },
    seekTo(seconds) {
      if (resolvingCurrent) {
        seekOnLoad = seconds;
        return Promise.resolve();
      }
      return audioSeekTo(seconds);
    },
    setRate(rate) {
      rateOnLoad = rate;
      return audioSetRate(rate);
    },
    setVolume(volume) {
      if (resolvingCurrent) {
        volumeOnLoad = volume;
        return Promise.resolve();
      }
      return audioSetVolume(volume);
    },
    setStopAt: audioSetStopAt,
    setSleepTimer: audioSetSleepTimer,
    setRemoteControls: audioSetRemoteControls,
    setNowPlaying: audioSetNowPlaying,
    async stop() {
      startGeneration += 1;
      upcomingGeneration += 1;
      startLoading = false;
      resolvingCurrent = false;
      keyOfTrack.clear();
      nextTrackId = null;
      await audioStop();
    },
    subscribe(listener) {
      if (listeners.size === 0) listenToEngine();
      listeners.add(listener);
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        for (const subscription of engineSubscriptions) subscription.remove();
        engineSubscriptions = [];
      };
    },
  };
};
