import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { createContext, useContext } from "react";
import type { RepeatMode } from "@/utils/audio/queue";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";

/**
 * The music player's contract, the same whichever player is behind it: the
 * audio session on a phone, or the TV's empty one.
 */

export type { RepeatMode };

export interface TrackMediaInfo {
  mediaSource: MediaSourceInfo | null;
  isTranscoding: boolean;
}

export interface MusicPlayerState {
  currentTrack: BaseItemDto | null;
  queue: BaseItemDto[];
  originalQueue: BaseItemDto[]; // Original order before shuffle
  queueIndex: number;
  isPlaying: boolean;
  isLoading: boolean;
  loadingTrackId: string | null; // Track ID being loaded
  progress: number;
  duration: number;
  streamUrl: string | null;
  playSessionId: string | null;
  repeatMode: RepeatMode;
  shuffleEnabled: boolean;
  mediaSource: MediaSourceInfo | null;
  isTranscoding: boolean;
  trackMediaInfoMap: Record<string, TrackMediaInfo>;
}

export interface MusicPlayerContextType extends MusicPlayerState {
  // Playback control
  /** Whether there was something to play: offline, only what is downloaded is. */
  playTrack: (track: BaseItemDto, queue?: BaseItemDto[]) => boolean;
  /** As `playTrack`. */
  playQueue: (queue: BaseItemDto[], startIndex?: number) => boolean;
  playAlbum: (albumId: string, startIndex?: number) => void;
  playPlaylist: (playlistId: string, startIndex?: number) => void;
  /**
   * For a play that has to ask the server for its queue first. Claimed at the
   * press, it returns whether that press is still the latest one: `playTrack`,
   * `playQueue`, a later claim, a stop, a book and the end of the session all
   * supersede it.
   */
  claimPlay: () => () => boolean;
  pause: () => void;
  resume: () => void;
  togglePlayPause: () => void;
  next: () => void;
  previous: () => void;
  seek: (position: number) => void;
  stop: () => void;

  // Queue management
  addToQueue: (tracks: BaseItemDto | BaseItemDto[]) => void;
  playNext: (tracks: BaseItemDto | BaseItemDto[]) => void;
  removeFromQueue: (index: number) => void;
  moveInQueue: (fromIndex: number, toIndex: number) => void;
  reorderQueue: (newQueue: BaseItemDto[]) => void;
  clearQueue: () => void;
  jumpToIndex: (index: number) => void;
  /**
   * Whether tracks can be taken out of the queue, moved or shuffled: not while
   * a Cast receiver plays it, which has no command for any of those.
   */
  canEditQueue: boolean;

  // Modes
  setRepeatMode: (mode: RepeatMode) => void;
  toggleShuffle: () => void;

  /** The music's sleep timer; null where the player has none (the TV). */
  sleepTimer: SleepTimer | null;
  setSleepTimer: (timer: SleepTimer) => void;
}

export const defaultState: MusicPlayerState = {
  currentTrack: null,
  queue: [],
  originalQueue: [],
  queueIndex: 0,
  isPlaying: false,
  isLoading: false,
  loadingTrackId: null,
  progress: 0,
  duration: 0,
  streamUrl: null,
  playSessionId: null,
  repeatMode: "off",
  shuffleEnabled: false,
  mediaSource: null,
  isTranscoding: false,
  trackMediaInfoMap: {},
};

export const MusicPlayerContext = createContext<
  MusicPlayerContextType | undefined
>(undefined);

export const useMusicPlayer = () => {
  const context = useContext(MusicPlayerContext);
  if (!context) {
    throw new Error("useMusicPlayer must be used within MusicPlayerProvider");
  }
  return context;
};
