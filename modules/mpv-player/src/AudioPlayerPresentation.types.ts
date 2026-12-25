import type { RepeatMode } from "@/utils/audio/queue";
import type { PlayerScreenPlace } from "@/utils/player/playerPanel";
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

/** A first row that acts, above the rows; pressed, it comes back as a `listPlay` of its id. */
export type AudioPlayerListAction = {
  id: string;
  title: string;
  /** On its right, where the bar is ("7:27"): native reads it off its own clock. */
  showsPosition?: boolean;
};

/** A name field in the rows' place. */
export type AudioPlayerListPrompt = {
  /** In the list's title's place. */
  title: string;
  /** The field's first text, all of it selected. */
  value: string;
  /** Also what a screen reader calls the field. */
  placeholder: string;
  confirm: string;
  /** What the cross back to the rows says. */
  cancel: string;
  /** What went wrong, said under the field. */
  error: string | null;
  /** The request is on its way: the button waits; the sentence is what a screen reader says of it. */
  busy: string | null;
};

/** A pane of the panel: pressed, it asks for the list of that id. */
export type AudioPlayerListTab = { id: string; title: string };

export type AudioPlayerListRow = {
  /** Stable while the row moves. */
  id: string;
  title: string;
  subtitle?: string;
  imageUri?: string | null;
  /** In the image's place: a chapter's number. */
  number?: string;
  /** In the image's place: a drawing. */
  icon?: "bookmark";
  /** On the row's right. */
  trailing?: string;
  /** Being worked on: a spinner on the row's right; the sentence is what a screen reader says of it. */
  busy?: string;
  /** A check on the row's right, in the spinner's place; the sentence is what a screen reader says of it. */
  check?: string;
};

/** The list the panel shows, open as long as there is one: a window of its rows. */
export type AudioPlayerList = {
  id: string;
  title: string;
  /** The panes this list is one of, drawn in the title's place. */
  tabs?: AudioPlayerListTab[];
  /** Under the title: how many rows. */
  caption: string | null;
  /** Why it cannot be edited; null when it can. */
  note: string | null;
  /** Above `emptyText`. */
  emptyTitle?: string;
  emptyText: string;
  /** Handles and Remove. */
  editable: boolean;
  /** False: what is editable is removed, not moved. True when left out. */
  reorder?: boolean;
  /** The current row draws where the bar is, under its title. */
  showsProgress?: boolean;
  currentId: string | null;
  /** Above the current row. */
  currentLabel: string | null;
  /** Above the row after it. */
  nextLabel: string | null;
  /** The first row's index in the whole list. */
  offset: number;
  /** The first index the panel may show; 0 when left out. */
  first?: number;
  /** The whole list's length. */
  total: number;
  rows: AudioPlayerListRow[];
  action?: AudioPlayerListAction;
  /** Drawn instead of the rows and the action when there is one. */
  prompt?: AudioPlayerListPrompt | null;
  /** What just failed, said under the caption; the rows stay and answer. */
  error?: string | null;
};

/** What only a book shows. Its bar is the chapter's: `positionSec` and `durationSec` are the chapter's too. */
export type AudioPlayerBook = {
  /** The line above the bar; null for a book of one chapter. */
  chapterTitle: string | null;
  /** On that line's right: "6 of 12". */
  chapterCount: string | null;
  /** On the bar's right, before the time left: "1 h 15 min left · 44%", "Finished". */
  note: string | null;
  /** The speed's button: "1.25×". */
  speedLabel: string;
  /** Not 1×: in the active color. */
  speedOn: boolean;
  /** A bookmark was just added: the button is filled, and its name says so. */
  bookmarked: boolean;
};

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
    | "nextTrack"
    | "previousChapter"
    | "nextChapter"
    /** Whole sentences, the seconds in them. */
    | "skipBack"
    | "skipForward"
    | "bookmark"
    /** The bookmark's name while `book.bookmarked` is true. */
    | "bookmarkAdded"
    | "speed"
    | "bookPanel"
    | "openChapters"
    | "listRemove"
    | "listMove"
    | "listPlaying",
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
  /** Where the screen stands; left out, full screen. iOS only. */
  place?: PlayerScreenPlace;
  /** Full screen opened from the panel: its chevron asks for the panel back. */
  closesToPanel?: boolean;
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
  /** The same for a screen reader, which reads each new text out: in minutes, not seconds. */
  sleepTimerSpoken: string | null;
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
  /** In a book, past the chapter's edge too: the bar's seek stops there. */
  | { type: "skip"; direction: "back" | "forward" }
  | { type: "rate"; rate: number }
  | { type: "shuffle" | "repeat" | "favorite" | "bookmark" }
  | { type: "menu"; id: string }
  /** `around` is an index in the whole list, the rows wanted next to it. */
  | { type: "listOpen"; list: string; around?: number }
  /** The panel was closed by hand. */
  | { type: "listClose"; list: string }
  | { type: "listPlay"; list: string; id: string }
  /** Indexes in the whole list. */
  | { type: "listMove"; list: string; from: number; to: number }
  | { type: "listRemove"; list: string; id: string }
  /** The name typed in the list's field, trimmed. */
  | { type: "listSubmit"; list: string; text: string };

/** An action as it arrives: `barSec` is what the bar showed, left out by the bar's own and the transport's. */
export type AudioPlayerPress = AudioPlayerAction & { barSec?: number };
