import { type AudiobookChapter, bookFromParts } from "@/utils/audiobooks/books";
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
  chapters: [] as Pick<AudiobookChapter, "title" | "start">[],
  chapterIndex: -1,
  isPlaying: false,
  isLoading: false,
  output: "phone" as "phone" | "cast",
  live: true,
  tvName: "Living room",
  position: 0,
  duration: 0,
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

export const loadBook = (part: object = {}) => {
  resetPlayers();
  players.book = bookFromParts([
    {
      Id: "p1",
      Name: "p1",
      Type: "AudioBook",
      ServerId: "s",
      ParentId: "f",
      ...part,
    },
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
    position: players.position,
    duration: players.duration,
  }),
};

const readSnapshot = () => ({
  output: players.output,
  live: players.live,
  durationSeconds: players.duration,
});
let snapshot = readSnapshot();
const positionListeners = new Set<(seconds: number) => void>();

/** The session's position moves, as it does each second. */
export const movePosition = (seconds: number) => {
  players.position = seconds;
  for (const listener of positionListeners) listener(seconds);
};

/** `@/services/audio/AudioSession`, with the part of the snapshot the bar reads. */
export const audioSessionModule = {
  audioSession: {
    subscribe: () => () => {},
    // One object until something changes, as useSyncExternalStore requires.
    getSnapshot: () => {
      const next = readSnapshot();
      if (JSON.stringify(next) !== JSON.stringify(snapshot)) snapshot = next;
      return snapshot;
    },
    getPosition: () => players.position,
    subscribePosition: (listener: (seconds: number) => void) => {
      positionListeners.add(listener);
      return () => positionListeners.delete(listener);
    },
  },
};

/** `@/modules/mpv-player/src/cast`, with the TV's name. */
export const castModule = {
  useRemoteTarget: () => ({
    target: players.output === "cast" ? { name: players.tvName } : null,
  }),
};
