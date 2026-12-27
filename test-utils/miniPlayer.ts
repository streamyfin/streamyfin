import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  NO_REMOTE_PLAYBACK,
  NO_REMOTE_TARGET,
  type RemotePlaybackState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import type { AudioOutput } from "@/services/audio/output";
import type { RepeatMode } from "@/utils/audio/queue";
import { type AudiobookChapter, bookFromParts } from "@/utils/audiobooks/books";
import {
  castDoubleModule,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitRemoteTarget,
} from "./cast";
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
  output: "phone" as AudioOutput["id"],
  live: true,
  position: 0,
  duration: 0,
  entries: [] as { key: string; item: BaseItemDto }[],
  index: 0,
  repeat: "off" as RepeatMode,
});

export const players = nothingPlaying();

/** The Cast module's state: its hooks and commands stay real over it. */
export const tv = createCastDoubleState();

export const resetPlayers = () => {
  Object.assign(players, nothingPlaying());
  tv.remoteTarget = NO_REMOTE_TARGET;
  tv.remotePlayback = NO_REMOTE_PLAYBACK;
};

/** The audio session plays on the TV, "Living Room TV". */
export const playOnTv = () => {
  players.output = "cast";
  tv.remoteTarget = castDoubleTarget("connected");
};

const film: RemotePlaybackState = {
  ...NO_REMOTE_PLAYBACK,
  connected: true,
  phase: "playing",
  itemId: "film-1",
  title: "The film",
  positionSec: 100,
  durationSec: 1200,
};

/** The TV plays a film, "The film", and the phone nothing. */
export const loadFilm = (state: Partial<RemotePlaybackState> = {}) => {
  resetPlayers();
  players.live = false;
  tv.remoteTarget = castDoubleTarget("connected");
  tv.remotePlayback = { ...film, ...state };
};

/** The TV moves on, and says so. */
export const moveTv = (state: Partial<RemotePlaybackState>) => {
  tv.remotePlayback = { ...tv.remotePlayback, ...state };
  emitCastEvent(tv, "onRemotePlaybackChanged", tv.remotePlayback);
};

export const disconnectTv = () => {
  moveTv(NO_REMOTE_PLAYBACK);
  emitRemoteTarget(tv, NO_REMOTE_TARGET);
};

/** The calls the bar makes, by player. */
export const musicControls = {
  next: jest.fn(),
  previous: jest.fn(),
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

/** A queue of three tracks, "One", "Two" and "Three", each by an artist of its own. */
export const loadQueue = (index = 1, repeat: RepeatMode = "off") => {
  resetPlayers();
  players.entries = ["One", "Two", "Three"].map((name) => ({
    key: name,
    item: { Id: name, Name: name, Artists: [`Artist of ${name}`] },
  }));
  playQueueAt(index);
  players.repeat = repeat;
};

/** The session goes to this place of the queue. */
export const playQueueAt = (index: number) => {
  players.index = index;
  players.track = players.entries[index].item;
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

export const jellyfinModule = makeJellyfinAtomsModule(makeApi(), {
  Id: "user-1",
});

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
  entries: players.entries,
  index: players.index,
  repeat: players.repeat,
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

/** `@/modules/mpv-player/src/cast/CastModule` */
export const castNativeModule = {
  __esModule: true,
  CastNative: castDoubleModule(() => tv),
};
