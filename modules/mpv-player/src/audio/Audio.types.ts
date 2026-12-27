/**
 * The audio engine of the native module (`StreamyfinAudio`): mpv with no picture, the lock screen and the
 * media session. It holds the track that plays and the next one; the app's audio session decides the rest.
 * Its rules are pinned by the shared vectors in `e2e/fixtures/audio-engine`.
 */

export type AudioPlaybackState =
  | "idle"
  | "loading"
  | "playing"
  | "paused"
  | "buffering"
  | "ended"
  | "error";

/** Who asked: the app, the lock screen or a headset, or the system (a call, unplugged headphones). */
export type AudioCause = "app" | "remote" | "interruption";

export interface AudioEngineTrack {
  id: string;
  url: string;
  headers?: Record<string, string>;
  title: string;
  artist?: string;
  album?: string;
  artworkUrl?: string;
  artworkHeaders?: Record<string, string>;
  durationSeconds?: number;
  /** 0 to 1, the track's own gain. */
  volume?: number;
  /** A constant rate mp3: a place in it is computed, not looked for from the first byte. */
  fastSeek?: boolean;
}

export interface AudioLoadOptions {
  startSeconds: number;
  play: boolean;
  rate: number;
}

export interface AudioRemoteControls {
  /** A book gets the two jumps on the lock screen and the spoken audio focus; music gets next and previous. */
  kind: "music" | "book";
  skipBackSeconds: number;
  skipForwardSeconds: number;
  /** A lock screen play after a longer pause is asked of the app (`onAudioRemoteRequest`), so it can rewind first. */
  askPlayAfterPausedMs: number | null;
}

export interface AudioSnapshot {
  trackId: string | null;
  nextTrackId: string | null;
  state: AudioPlaybackState;
  playWhenReady: boolean;
  positionSeconds: number;
  durationSeconds: number;
  rate: number;
  sleepTimerRemainingMs: number | null;
}

export type AudioNowPlaying = Pick<
  AudioEngineTrack,
  "title" | "artist" | "album" | "artworkUrl" | "artworkHeaders"
>;

export type AudioNativeEvents = {
  onAudioState: (e: {
    trackId: string | null;
    state: AudioPlaybackState;
    playWhenReady: boolean;
    positionSeconds: number;
    durationSeconds: number;
    cause: AudioCause;
  }) => void;
  onAudioProgress: (e: {
    trackId: string;
    positionSeconds: number;
    durationSeconds: number;
  }) => void;
  onAudioSeeked: (e: {
    trackId: string;
    positionSeconds: number;
    cause: AudioCause;
  }) => void;
  onAudioAdvanced: (e: {
    fromTrackId: string;
    fromPositionSeconds: number;
    toTrackId: string;
  }) => void;
  onAudioEnded: (e: { trackId: string; positionSeconds: number }) => void;
  onAudioRemoteRequest: (e: {
    request: "next" | "previous" | "play";
    positionSeconds: number;
  }) => void;
  onAudioSleepTimer: (e: {
    reason: "elapsed" | "stopAt";
    positionSeconds: number;
  }) => void;
  onAudioError: (e: {
    trackId: string | null;
    message: string;
    positionSeconds: number;
  }) => void;
};

export interface AudioSubscription {
  remove(): void;
}
