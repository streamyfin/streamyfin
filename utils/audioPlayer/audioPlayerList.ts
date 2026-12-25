import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { QueryStatus } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { AUDIO_PLAYER_LIST_WINDOW } from "@/constants/AudioPlayer";
import type {
  AudioPlayerList,
  AudioPlayerListTab,
} from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { SessionEntry } from "@/services/audio/output";
import {
  type Audiobook,
  type AudiobookChapter,
  authorLine,
  chapterDisplayTitle,
  chapterIndexAt,
} from "@/utils/audiobooks/books";
import { formatBookLength, formatClock } from "@/utils/audiobooks/format";
import type { AudiobookBookmark } from "@/utils/audiobooks/storage";

export const PLAYLISTS_LIST_ID = "playlists";
/** The row above the playlists that makes one. */
export const PLAYLIST_NEW_ID = "playlist.new";

/** A book's lists, each one a pane of the panel. */
export const BOOK_LISTS = ["chapters", "bookmarks", "upNext"] as const;

/** The row above the bookmarks: played, it adds one where the book is. */
export const BOOKMARK_ADD_ID = "bookmark.add";

/** The rows to send of a list of `total`: `size` at most, with `around` in their middle where the ends allow it. */
export const listWindow = (
  total: number,
  around: number,
  size: number,
): { offset: number; count: number } => {
  const count = Math.min(size, total);
  const start = around - Math.floor(size / 2);
  return { offset: Math.max(0, Math.min(start, total - count)), count };
};

/**
 * The queue as the audio screen lists it: the entry playing, then what comes after it. What played before is not
 * listed, though every index stays one of the whole queue.
 */
export const queueList = ({
  entries,
  index,
  editable,
  around,
  imageUri,
  t,
}: {
  entries: SessionEntry[];
  index: number;
  editable: boolean;
  /** An index in the whole queue; null for the entry playing. */
  around: number | null;
  imageUri: (item: BaseItemDto) => string | null;
  t: TFunction;
}): AudioPlayerList => {
  const listed = entries.length - index;
  const window = listWindow(
    listed,
    (around ?? index) - index,
    AUDIO_PLAYER_LIST_WINDOW,
  );
  const offset = index + window.offset;
  return {
    id: "queue",
    title: t("music.queue"),
    caption:
      listed > 0 ? t("music.queue_track_count", { count: listed }) : null,
    note: editable ? null : t("music.queue_read_only_on_tv"),
    emptyText: t("music.queue_empty"),
    editable,
    currentId: entries[index]?.key ?? null,
    currentLabel: t("music.now_playing"),
    nextLabel: t("music.up_next"),
    offset,
    first: index,
    total: entries.length,
    rows: entries.slice(offset, offset + window.count).map(({ key, item }) => ({
      id: key,
      title: item.Name ?? "",
      subtitle: item.Artists?.join(", ") || item.AlbumArtist || undefined,
      imageUri: imageUri(item),
    })),
  };
};

/** What an empty list of playlists is: still coming, not received, or empty. */
const NO_PLAYLISTS_TEXT = {
  pending: "common.loading",
  error: "common.something_went_wrong",
  success: "music.no_playlists",
} as const satisfies Record<QueryStatus, string>;

/** An add on its way, or just done. */
export type PlaylistAdd = { id: string; state: "sending" | "added" };

const addMark = (
  { state }: PlaylistAdd,
  { Name }: BaseItemDto,
  t: TFunction,
) =>
  state === "sending"
    ? { busy: t("common.loading") }
    : { check: t("music.playlists.added_to", { name: Name }) };

/** The playlists a track can be added to, or the field that names a new one. */
export const playlistList = ({
  playlists,
  status,
  naming,
  add,
  error,
  imageUri,
  t,
}: {
  playlists: BaseItemDto[];
  status: QueryStatus;
  /** The name field, null while the rows show. */
  naming: { value: string; error: string | null; busy: boolean } | null;
  /** The add on its way or just made: its playlist's row alone has the spinner, then the check. */
  add: PlaylistAdd | null;
  /** Why the last add failed. */
  error: string | null;
  imageUri: (item: BaseItemDto) => string | null;
  t: TFunction;
}): AudioPlayerList => ({
  id: PLAYLISTS_LIST_ID,
  title: t("music.track_options.add_to_playlist"),
  caption: null,
  note: null,
  emptyText: t(NO_PLAYLISTS_TEXT[status]),
  editable: false,
  currentId: null,
  currentLabel: null,
  nextLabel: null,
  offset: 0,
  total: playlists.length,
  error,
  action: { id: PLAYLIST_NEW_ID, title: t("music.playlists.create_new") },
  ...(naming
    ? {
        prompt: {
          title: t("music.playlists.create_playlist"),
          placeholder: t("music.playlists.enter_name"),
          confirm: t("music.playlists.create"),
          cancel: t("common.back"),
          ...naming,
          busy: naming.busy ? t("common.loading") : null,
        },
      }
    : {}),
  rows: playlists.map((playlist) => ({
    id: playlist.Id ?? "",
    title: playlist.Name ?? "",
    subtitle: `${playlist.ChildCount ?? 0} ${t("music.tabs.tracks")}`,
    imageUri: imageUri(playlist),
    ...(add && playlist.Id === add.id ? addMark(add, playlist, t) : {}),
  })),
});

const paneTitle = (id: (typeof BOOK_LISTS)[number], t: TFunction): string => {
  switch (id) {
    case "chapters":
      return t("chapters.title");
    case "bookmarks":
      return t("audiobooks.bookmarks");
    case "upNext":
      return t("audiobooks.up_next");
  }
};

export const bookTabs = (t: TFunction): AudioPlayerListTab[] =>
  BOOK_LISTS.map((id) => ({ id, title: paneTitle(id, t) }));

/** What a book's three lists have in common; each one overrides what it has of its own. */
const bookPane = (id: (typeof BOOK_LISTS)[number], t: TFunction) => ({
  id,
  title: paneTitle(id, t),
  tabs: bookTabs(t),
  note: null,
  emptyText: "",
  currentId: null,
  currentLabel: null,
  nextLabel: null,
  offset: 0,
});

export const chapterName = (
  chapter: AudiobookChapter,
  index: number,
  t: TFunction,
): string =>
  chapterDisplayTitle(chapter, index, (number) =>
    t("chapters.chapter_number", { number }),
  );

/** The book's chapters, each row's id its index. */
export const chapterList = ({
  chapters,
  chapterIndex,
  bookDurationSec,
  around,
  t,
}: {
  chapters: AudiobookChapter[];
  /** -1 for none. */
  chapterIndex: number;
  bookDurationSec: number;
  /** An index in the whole list; null for the chapter playing. */
  around: number | null;
  t: TFunction;
}): AudioPlayerList => {
  const { offset, count } = listWindow(
    chapters.length,
    around ?? chapterIndex,
    AUDIO_PLAYER_LIST_WINDOW,
  );
  return {
    ...bookPane("chapters", t),
    caption: t("audiobooks.chapter_count_length", {
      count: chapters.length,
      length: formatBookLength(bookDurationSec, t),
    }),
    editable: false,
    showsProgress: true,
    currentId: chapterIndex < 0 ? null : String(chapterIndex),
    offset,
    total: chapters.length,
    rows: chapters.slice(offset, offset + count).map((chapter, place) => {
      const index = offset + place;
      return {
        id: String(index),
        number: String(index + 1),
        title: chapterName(chapter, index, t),
        trailing: formatBookLength(chapter.end - chapter.start, t),
      };
    }),
  };
};

/** The book's bookmarks, each placed in its chapter as the bar is, or in a book of one chapter by its time alone. */
export const bookmarkList = ({
  bookmarks,
  chapters,
  t,
}: {
  bookmarks: AudiobookBookmark[];
  chapters: AudiobookChapter[];
  t: TFunction;
}): AudioPlayerList => {
  const place = (position: number) => {
    if (chapters.length < 2) return { title: formatClock(position) };
    const index = chapterIndexAt(chapters, position);
    const chapter = chapters[index];
    return {
      title: chapterName(chapter, index, t),
      subtitle: t("audiobooks.bookmark_into_chapter", {
        time: formatClock(position - chapter.start),
        number: index + 1,
      }),
    };
  };
  return {
    ...bookPane("bookmarks", t),
    caption:
      bookmarks.length > 0
        ? t("audiobooks.bookmark_count", { count: bookmarks.length })
        : null,
    emptyTitle: t("audiobooks.no_bookmarks"),
    emptyText: t("audiobooks.no_bookmarks_hint"),
    editable: true,
    reorder: false,
    total: bookmarks.length,
    rows: bookmarks.map(({ id, position }) => ({
      id,
      icon: "bookmark",
      ...place(position),
    })),
    action: {
      id: BOOKMARK_ADD_ID,
      title: t("audiobooks.add_bookmark"),
      showsPosition: true,
    },
  };
};

/** The book playing, then those waiting: a row's index is one more than its place in the queue. */
export const upNextList = ({
  book,
  queue,
  imageUri,
  t,
}: {
  book: Audiobook;
  queue: Audiobook[];
  imageUri: (book: Audiobook) => string | null;
  t: TFunction;
}): AudioPlayerList => {
  const books = [book, ...queue];
  return {
    ...bookPane("upNext", t),
    caption:
      queue.length > 0
        ? t("audiobooks.book_count", { count: queue.length })
        : null,
    note: queue.length > 0 ? null : t("audiobooks.queue_empty"),
    editable: true,
    currentId: book.id,
    currentLabel: t("audiobooks.now_playing"),
    nextLabel: t("audiobooks.up_next"),
    total: books.length,
    rows: books.map((listed) => ({
      id: listed.id,
      title: listed.title,
      subtitle: authorLine(listed) ?? undefined,
      imageUri: imageUri(listed),
    })),
  };
};
