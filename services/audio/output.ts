import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import type {
  AudioCause,
  AudioPlaybackState,
  AudioRemoteControls,
} from "@/modules/mpv-player";

/**
 * Where the audio session plays: the phone's own engine, or a TV, which is a Cast receiver or a Play On device. The
 * session decides what plays; an output plays it and says what happened,
 * always with the position, in the entry keys of the session's queue.
 */

export interface SessionEntry {
  key: string;
  item: BaseItemDto;
}

export type SleepMode = "off" | "duration" | "endOfTrack" | "stopAt";

/** A sleep timer as the screens show it: what is left of a duration, null for the other modes. */
export interface SleepTimerState {
  mode: SleepMode;
  remainingMs: number | null;
}

/** What the output can do, so the screens offer only that. */
export interface OutputFeatures {
  rate: { min: number; max: number } | null;
  queueEdit: boolean;
  /** False on an output that cannot repeat; left out, it can. */
  repeat?: false;
  sleepTimer: boolean;
}

export type OutputEvent =
  | {
      type: "state";
      key: string | null;
      state: AudioPlaybackState;
      playWhenReady: boolean;
      positionSeconds: number;
      durationSeconds: number;
      cause: AudioCause;
    }
  | {
      type: "progress";
      key: string;
      positionSeconds: number;
      durationSeconds: number;
    }
  | { type: "seeked"; key: string; positionSeconds: number }
  | {
      type: "advanced";
      fromKey: string;
      fromPositionSeconds: number;
      toKey: string;
      /**
       * The device went there past or back over other entries, or after the
       * queue's end: chosen on it, or several tracks on while the phone slept.
       * The session follows it, instead of answering with its own next.
       */
      jumped?: true;
    }
  | { type: "ended"; key: string; positionSeconds: number }
  | { type: "remoteRequest"; request: "next" | "previous" | "play" }
  | {
      type: "sleepTimer";
      reason: "elapsed" | "stopAt";
      positionSeconds: number;
    }
  /** The timer an output that keeps it itself (the TV) runs, as it said: the session shows it. */
  | { type: "sleepTimerState"; timer: SleepTimerState }
  /** A track was resolved to what will play, before it plays. */
  | {
      type: "resolved";
      key: string;
      playSessionId: string | null;
      mediaSource: MediaSourceInfo | null;
      isTranscoding: boolean;
      url: string;
    }
  /** `slot` says which of the two failed: the entry playing, or the one armed after it (with repeat one, the same key). */
  | {
      type: "error";
      key: string | null;
      slot: "current" | "next";
      message: string;
    }
  /**
   * The output went away on its own (a TV that disconnected, or that another
   * sender took): the session stays on `key`, at the position. `playing` says
   * whether it still played, so a Change to another TV carries it there.
   */
  | {
      type: "lost";
      key: string | null;
      positionSeconds: number;
      playing?: boolean;
      /** The output would not play it (a book the TV cannot): it goes on, as asked, on the phone. */
      handedBack?: boolean;
    }
  /**
   * An output that holds the queue itself (the TV) holds another one than the
   * session sent: another sender edited it, or it refused an edit. The session
   * takes it as it is in place of the entries the output held (`replaced`,
   * keys), `index` being the entry playing; what the TV never held stays.
   */
  | {
      type: "queue";
      entries: SessionEntry[];
      index: number;
      replaced: string[];
    }
  /** What `features()` returns changed. */
  | { type: "features" }
  /**
   * The speed an output that keeps its own (the TV) plays at, as it shows it:
   * the one asked within its range, or one set there. The session shows it and
   * keeps the speed it asked for, which the next output gets.
   */
  | { type: "rate"; rate: number };

export interface OutputStart {
  /** What the queue holds: an output that cannot play books yet gives them back. */
  kind?: "music" | "book";
  /** The entries before the current one, in order: a TV holds a window of the queue around it. */
  previous?: SessionEntry[];
  current: SessionEntry;
  upcoming: SessionEntry[];
  startSeconds: number;
  /**
   * What the app set for the current entry (a book's chapter and cover), asked
   * as the entry is loaded: it is set before then, and can change meanwhile.
   */
  nowPlaying?: () => NowPlayingInfo | undefined;
  play: boolean;
  rate: number;
  /**
   * Sent by a press (a Play on a list, a playing queue moved to a TV that
   * connects): an output that plays it elsewhere says so once it does, for
   * the app to show it.
   */
  reveal?: boolean;
  /** The phone's own copy of the current entry just failed: this start streams it. */
  skipLocalCopy?: boolean;
}

export interface NowPlayingInfo {
  title: string;
  artist?: string;
  album?: string;
  artworkUrl?: string;
  artworkHeaders?: Record<string, string>;
}

export interface AudioOutput {
  readonly id: "phone" | "cast" | "playon";
  /** True when the output reports to the server itself (the TV). */
  readonly reportsItself: boolean;
  /**
   * An output that holds the queue itself (the TV) takes up to this many
   * upcoming entries, and hears of every change among them. Without it, the
   * session's own limit, and only a change of the next entry (the phone arms
   * that one alone).
   */
  readonly upcomingLimit?: number;
  features(): OutputFeatures;
  start(request: OutputStart): Promise<void>;
  /**
   * What follows the current entry, in order; an output arms what it can of it.
   * `previous`, the entries before the current one, tells a TV where repeat all
   * comes back to.
   */
  setUpcoming(
    upcoming: SessionEntry[],
    previous?: SessionEntry[],
  ): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(seconds: number): Promise<void>;
  setRate(rate: number): Promise<void>;
  /** 0 to 1, for what plays now; a track armed next keeps the volume it was armed with. */
  setVolume(volume: number): Promise<void>;
  setStopAt(seconds: number | null): Promise<void>;
  setSleepTimer(
    timer: { durationMs: number; fadeMs: number } | null,
  ): Promise<void>;
  /**
   * Set on an output that keeps the sleep timer itself (the TV): it stops at
   * the end of the entry playing on its own, and a new timer replaces the one
   * it runs. The session leaves what follows armed on it, and clears a timer
   * there only to turn it off.
   */
  setSleepAtEnd?(): Promise<void>;
  setRemoteControls(controls: AudioRemoteControls): Promise<void>;
  setNowPlaying(info: NowPlayingInfo): Promise<void>;
  stop(): Promise<void>;
  subscribe(listener: (event: OutputEvent) => void): () => void;
}
