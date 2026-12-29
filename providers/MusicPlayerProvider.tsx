import type React from "react";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import {
  defaultState,
  MusicPlayerContext,
  type MusicPlayerContextType,
} from "@/providers/music/MusicPlayerContext";

const noop = () => {};

interface MusicPlayerProviderProps {
  children: ReactNode;
}

// The TV has no music player: every control does nothing.
const TVMusicPlayerProvider: React.FC<MusicPlayerProviderProps> = ({
  children,
}) => {
  const value: MusicPlayerContextType = {
    ...defaultState,
    playTrack: () => false,
    playQueue: () => false,
    playAlbum: noop,
    playPlaylist: noop,
    claimPlay: () => () => false,
    pause: noop,
    resume: noop,
    togglePlayPause: noop,
    next: noop,
    previous: noop,
    seek: noop,
    stop: noop,
    addToQueue: noop,
    playNext: noop,
    removeFromQueue: noop,
    moveInQueue: noop,
    reorderQueue: noop,
    clearQueue: noop,
    jumpToIndex: noop,
    canEditQueue: false,
    setRepeatMode: noop,
    toggleShuffle: noop,
    sleepTimer: null,
    setSleepTimer: noop,
  };

  return (
    <MusicPlayerContext.Provider value={value}>
      {children}
    </MusicPlayerContext.Provider>
  );
};

export {
  type RepeatMode,
  useMusicPlayer,
} from "@/providers/music/MusicPlayerContext";

// The phone plays music through the audio session. Required only there, so
// the TV never loads it.
export const MusicPlayerProvider: React.FC<MusicPlayerProviderProps> =
  Platform.isTV
    ? TVMusicPlayerProvider
    : (
        require("@/providers/music/SessionMusicPlayerProvider") as typeof import("@/providers/music/SessionMusicPlayerProvider")
      ).SessionMusicPlayerProvider;
