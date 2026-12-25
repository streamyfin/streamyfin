import type { AudioPlayerPress } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { AudiobookPlayerContextType } from "@/providers/audiobooks/AudiobookPlayerContext";
import type { Audiobook } from "@/utils/audiobooks/books";
import { BOOKMARK_ADD_ID } from "./audioPlayerList";
import { audioMenuCommand } from "./audioPlayerMenu";
import { bookPositionOf, type ChapterBar } from "./chapterBar";

export interface BookOnScreen {
  book: Audiobook;
  player: AudiobookPlayerContextType;
  /** The bar as it was last sent: a place on it is one of its chapter. */
  bar: ChapterBar;
  /** The bookmark's button added one. */
  onBookmarkAdded: () => void;
}

/** Where the bar was at the press: it moves on by itself between two places of the player. */
const addBookmarkShown = (
  { player, bar }: BookOnScreen,
  { barSec }: AudioPlayerPress,
) =>
  player.addBookmark(
    barSec === undefined ? undefined : bookPositionOf(bar, barSec),
  );

/** A row played: a chapter, a bookmark, or a book waiting. */
const playRow = (
  shown: BookOnScreen,
  action: Extract<AudioPlayerPress, { type: "listPlay" }>,
): void | Promise<void> => {
  const { book, player } = shown;
  const { list, id } = action;
  switch (list) {
    case "chapters":
      return player.isLoading ? undefined : player.jumpToChapter(Number(id));
    case "bookmarks": {
      if (id === BOOKMARK_ADD_ID) {
        addBookmarkShown(shown, action);
        return;
      }
      if (player.isLoading) return;
      const bookmark = player
        .getBookmarks(book.id)
        .find((kept) => kept.id === id);
      return bookmark && player.seekTo(bookmark.position);
    }
    case "upNext": {
      const place = player.queue.findIndex((waiting) => waiting.id === id);
      if (place >= 0) player.playFromQueue(place);
      return;
    }
  }
};

/**
 * What a press asks of the books' player, never of the session: that one knows
 * files, not chapters. While a book loads nothing moves it: the load has its
 * own place, and one picked meanwhile is lost.
 */
export const runOnBook = (
  action: AudioPlayerPress,
  shown: BookOnScreen,
): void | Promise<void> => {
  const { book, player, bar } = shown;
  switch (action.type) {
    case "play":
      return player.play();
    case "pause":
      return player.pause();
    case "next":
      return player.isLoading ? undefined : player.nextChapter();
    case "previous":
      return player.isLoading ? undefined : player.previousChapter();
    case "skip":
      if (player.isLoading) return;
      return action.direction === "back"
        ? player.skipBackward()
        : player.skipForward();
    case "seek":
      if (player.isLoading) return;
      return player.seekTo(bookPositionOf(bar, action.positionSec));
    case "rate":
      return player.setRate(action.rate);
    case "bookmark":
      if (addBookmarkShown(shown, action)) shown.onBookmarkAdded();
      return;
    case "menu": {
      const command = audioMenuCommand(action.id);
      if (command?.kind === "sleepTimer")
        return player.setSleepTimer(command.timer);
      if (command?.kind === "rate") return player.setRate(command.rate);
      return;
    }
    case "listPlay":
      return playRow(shown, action);
    case "listRemove": {
      if (action.list === "bookmarks")
        return player.removeBookmark(book.id, action.id);
      if (action.list !== "upNext") return;
      const place = player.queue.findIndex(({ id }) => id === action.id);
      if (place >= 0) player.removeFromQueue(place);
      return;
    }
    case "listMove":
      // The first row is the book playing, which stays there: the queue starts after it.
      if (action.list === "upNext" && action.from > 0)
        player.moveInQueue(action.from - 1, Math.max(action.to - 1, 0));
      return;
    // Music's, and the panel's own, which the controller answers.
    case "shuffle":
    case "repeat":
    case "favorite":
    case "listOpen":
    case "listClose":
    case "listSubmit":
      return;
    default:
      action satisfies never;
  }
};
