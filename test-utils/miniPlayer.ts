import { bookFromParts } from "@/utils/audiobooks/books";
import { makeApi } from "./jellyfinApi";
import { makeJellyfinAtomsModule } from "./jellyfinProvider";

/**
 * What the mini player reads, for the specs of the bar and of the tab content
 * that docks it. A spec wires each module with `jest.mock` and fills
 * `players`; `resetPlayers()` goes back to nothing playing.
 */

const nothingPlaying = () => ({
  track: null as unknown,
  book: null as unknown,
  chapters: [] as unknown[],
  chapterIndex: -1,
  isPlaying: false,
  isLoading: false,
  output: "phone" as "phone" | "cast",
  live: true,
  tvName: "Living room",
});

export const players = nothingPlaying();

export const resetPlayers = () => {
  Object.assign(players, nothingPlaying());
};

/** The calls the bar makes, by player. */
export const musicControls = {
  next: jest.fn(),
  stop: jest.fn(),
  togglePlayPause: jest.fn(),
};
export const bookControls = {
  skipBackward: jest.fn(),
  stop: jest.fn(),
  togglePlayPause: jest.fn(),
};

export const loadTrack = (track: object = {}) => {
  resetPlayers();
  players.track = { Id: "t1", Name: "Song", ...track };
};

export const loadBook = () => {
  resetPlayers();
  players.book = bookFromParts([
    { Id: "p1", Name: "p1", Type: "AudioBook", ServerId: "s", ParentId: "f" },
  ]);
};

export const jellyfinModule = makeJellyfinAtomsModule(makeApi());

/** `@/providers/MusicPlayerProvider` */
export const musicPlayerModule = {
  useMusicPlayer: () => ({
    currentTrack: players.track,
    isPlaying: players.isPlaying,
    isLoading: players.isLoading,
    ...musicControls,
  }),
};

/** `@/providers/AudiobookPlayerProvider` */
export const audiobookPlayerModule = {
  useAudiobookPlayer: () => ({
    book: players.book,
    chapters: players.chapters,
    isPlaying: players.isPlaying,
    isLoading: players.isLoading,
    ...bookControls,
  }),
  useAudiobookProgress: () => ({
    chapterIndex: players.chapterIndex,
    position: 0,
    duration: 0,
  }),
};

let snapshot = { output: players.output, live: players.live };

/** `@/services/audio/AudioSession`, with the part of the snapshot the bar reads. */
export const audioSessionModule = {
  audioSession: {
    subscribe: () => () => {},
    // One object until something changes, as useSyncExternalStore requires.
    getSnapshot: () => {
      if (
        snapshot.output !== players.output ||
        snapshot.live !== players.live
      ) {
        snapshot = { output: players.output, live: players.live };
      }
      return snapshot;
    },
  },
};

/** `@/modules/mpv-player/src/cast`, with the TV's name. */
export const castModule = {
  useRemoteTarget: () => ({
    target: players.output === "cast" ? { name: players.tvName } : null,
  }),
};
