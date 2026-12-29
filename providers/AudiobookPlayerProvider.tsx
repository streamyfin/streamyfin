import type React from "react";
import { type ReactNode, useMemo } from "react";
import { Platform } from "react-native";
import {
  AudiobookPlayerContext,
  type AudiobookPlayerContextType,
  initialState,
} from "@/providers/audiobooks/AudiobookPlayerContext";

export type {
  PartMedia,
  PlayBookOptions,
} from "@/providers/audiobooks/AudiobookPlayerContext";
export {
  useAudiobookPlayer,
  useAudiobookProgress,
} from "@/providers/audiobooks/AudiobookPlayerContext";

interface Props {
  children: ReactNode;
}

const noop = () => {};
const asyncNoop = async () => {};

// The TV has no audiobook player: every control does nothing.
const TVAudiobookPlayerProvider: React.FC<Props> = ({ children }) => {
  const value = useMemo<AudiobookPlayerContextType>(
    () => ({
      ...initialState,
      playBook: asyncNoop,
      play: asyncNoop,
      pause: asyncNoop,
      togglePlayPause: asyncNoop,
      seekTo: asyncNoop,
      skipBy: asyncNoop,
      skipBackward: asyncNoop,
      skipForward: asyncNoop,
      nextChapter: asyncNoop,
      previousChapter: asyncNoop,
      jumpToChapter: asyncNoop,
      setRate: asyncNoop,
      setSleepTimer: noop,
      stop: asyncNoop,
      addToQueue: noop,
      playNext: noop,
      removeFromQueue: noop,
      moveInQueue: noop,
      clearQueue: noop,
      playFromQueue: noop,
      markFinished: asyncNoop,
      markUnfinished: asyncNoop,
      addBookmark: () => null,
      removeBookmark: noop,
      getBookmarks: () => [],
    }),
    [],
  );
  return (
    <AudiobookPlayerContext.Provider value={value}>
      {children}
    </AudiobookPlayerContext.Provider>
  );
};

// The phone plays books through the audio session. Required only there, so
// the TV never loads it.
export const AudiobookPlayerProvider: React.FC<Props> = Platform.isTV
  ? TVAudiobookPlayerProvider
  : (
      require("@/providers/audiobooks/SessionAudiobookPlayerProvider") as typeof import("@/providers/audiobooks/SessionAudiobookPlayerProvider")
    ).SessionAudiobookPlayerProvider;
