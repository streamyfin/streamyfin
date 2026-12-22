import type { RepeatMode } from "@/utils/audio/queue";
import type {
  NativePlayerMetadata,
  NativePlayerStrings,
  NativePlayerUIOptions,
} from "./NativePlayerPresentation.types";
import type {
  RemotePlayerTint,
  RemoteTechnicalLine,
} from "./RemotePlayerPresentation.types";

export type AudioPlayerKind = "music" | "book";

/**
 * Which buttons the audio screen draws, and which answer, decided by JS from
 * what the output can do (utils/audioPlayer/audioPlayerCapabilities.ts).
 */
export type AudioPlayerCapabilities = {
  /** The button is there. */
  shuffle: boolean;
  /** It answers; false draws it dimmed. */
  shuffleEnabled: boolean;
  repeat: boolean;
  favorite: boolean;
  /** The queue button. */
  queue: boolean;
  /** Handles and Remove in a list. */
  queueEdit: boolean;
  sleepTimer: boolean;
  /** Null hides the speed. */
  speed: { min: number; max: number } | null;
  bookmark: boolean;
  /** The three-pane panel of a book. */
  bookPanel: boolean;
  showsPreviousNext: boolean;
  canGoNext: boolean;
};

/** The button a menu line is under. */
export type AudioPlayerMenuGroup = "more" | "sleepTimer" | "speed";

export type AudioPlayerMenuIcon =
  | "playNext"
  | "addToQueue"
  | "addToPlaylist"
  | "download"
  | "downloaded"
  | "delete"
  | "album"
  | "artist";

/** A line of one of the audio screen's menus, in the order it is drawn. */
export type AudioPlayerMenuLine = {
  /** Comes back as `{ type: "menu", id }`. */
  id: string;
  group: AudioPlayerMenuGroup;
  /** A whole sentence, translated. */
  label: string;
  /** The menu's heading, not a choice. */
  role?: "title";
  icon?: AudioPlayerMenuIcon;
  /** The choice in effect. */
  checked?: boolean;
  /** False draws it greyed, and it does not answer. */
  enabled?: boolean;
  destructive?: boolean;
  /** Starts a group of lines. */
  separatorBefore?: boolean;
};

/** The list the panel shows. No field yet: the panel gives it its own. */
export type AudioPlayerList = Record<string, never>;

/** What only a book shows. No field yet: the book's places give it its own. */
export type AudioPlayerBook = Record<string, never>;

/** What a screen reader says of the audio screen's own buttons, English fallbacks as for `NativePlayerStrings`. */
export type AudioPlayerStrings = Partial<
  Record<
    | "shuffle"
    | "repeatOff"
    | "repeatAll"
    | "repeatOne"
    | "favorite"
    | "unfavorite"
    | "queue"
    | "more"
    | "previousTrack"
    | "nextTrack",
    string
  >
>;

export type AudioPlayerUIOptions = Pick<
  NativePlayerUIOptions,
  | "seekForwardSec"
  | "seekBackwardSec"
  | "hapticsEnabled"
  | "outputPickerStrings"
> & { strings: NativePlayerStrings & AudioPlayerStrings };

/**
 * All the audio screen shows of the audio session, music or a book. The
 * screen plays nothing: it draws this, and each press comes back as an
 * `onAudioPlayerAction`.
 */
export type AudioPlayerPresentConfig = {
  kind: AudioPlayerKind;
  metadata: NativePlayerMetadata;
  playing: boolean;
  loading: boolean;
  positionSec: number;
  durationSec: number;
  capabilities: AudioPlayerCapabilities;
  shuffled: boolean;
  repeat: RepeatMode;
  favorite: boolean;
  /** The time left under the moon, written by JS; null when the timer is off. */
  sleepTimerLabel: string | null;
  rate: number;
  /** The TV's name; null on the phone. */
  outputName: string | null;
  /** The TV's session is coming back: the bar and the transport wait. False on the phone. */
  reconnecting: boolean;
  /** Null until the artwork's color is known: the screen starts on the neutral, then fades to the tint. */
  tint: RemotePlayerTint | null;
  ui: AudioPlayerUIOptions;
  /** Custom proxy auth headers for the images the screen loads itself; left out when the user has none. */
  imageHeaders?: Record<string, string>;
  /** The technical info panel's lines, sent while it is open. */
  technicalLines?: RemoteTechnicalLine[];
  menu?: AudioPlayerMenuLine[];
  list?: AudioPlayerList | null;
  book?: AudioPlayerBook;
};

/** A press on the audio screen, for the audio session to act on. */
export type AudioPlayerAction =
  | { type: "play" | "pause" | "next" | "previous" }
  | { type: "seek"; positionSec: number }
  | { type: "rate"; rate: number }
  | { type: "shuffle" | "repeat" | "favorite" | "bookmark" }
  | { type: "menu"; id: string }
  | { type: "listOpen"; list: string }
  | { type: "listPlay"; list: string; id: string }
  | { type: "listMove"; list: string; from: number; to: number }
  | { type: "listRemove"; list: string; id: string };
