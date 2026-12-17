import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { createContext, useContext } from "react";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";
import type { MusicRepeatMode } from "@/utils/jellyfin/playbackModes";

/**
 * The music player's contract, the same whichever player is behind it: the
 * old one on react-native-track-player, the audio session (development gate),
 * or the TV's empty one.
 */

export type RepeatMode = MusicRepeatMode;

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
  // The native player exists. Nothing may poll it before this is true.
  isPlayerReady: boolean;

  // Playback control
  playTrack: (track: BaseItemDto, queue?: BaseItemDto[]) => void;
  playQueue: (queue: BaseItemDto[], startIndex?: number) => void;
  playAlbum: (albumId: string, startIndex?: number) => void;
  playPlaylist: (playlistId: string, startIndex?: number) => void;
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

  // Internal setters (for playback engine)
  setProgress: (progress: number) => void;
  setDuration: (duration: number) => void;
  setIsPlaying: (isPlaying: boolean) => void;
  /** Offers a heartbeat; says whether it went out. */
  reportProgress: () => boolean;
  onTrackEnd: () => void;
  syncFromTrackPlayer: () => void;

  // Audio caching
  triggerLookahead: () => void;

  /** The music's sleep timer; null where the player has none (the old player, the TV). */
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
