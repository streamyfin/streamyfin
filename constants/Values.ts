import type { ImageTransition } from "expo-image";
import { Platform } from "react-native";

export const TAB_HEIGHT = Platform.OS === "android" ? 58 : 74;

/** Top inset after the native Apple TV tab bar settles beyond the 60pt overscan. */
export const TVOS_TAB_BAR_TOP_INSET = 157;

// Matches `w-28` poster cards (approx 112px wide, 10/15 aspect ratio) + 2 lines of text.
export const POSTER_CAROUSEL_HEIGHT = 220;

// Bottom sheets size themselves to their content and stop here, as a share of
// the window height. The ceiling keeps the page visible behind a long list,
// which is what tells the user the sheet is a layer and not a new screen.
export const SHEET_MAX_HEIGHT_RATIO = 0.85;

// The grabber on top of a sheet, as @gorhom/bottom-sheet draws it: 4 points
// between two paddings of 10. It counts towards the ceiling above.
export const SHEET_HANDLE_HEIGHT = 24;

// Bottom sheet content padding, on top of the safe area insets.
export const SHEET_PADDING = 16;
export const SHEET_PADDING_TOP = 8;

// A filter that takes one value closes its sheet this long after the choice,
// so the check mark is seen.
export const FILTER_SINGLE_CHOICE_CLOSE_DELAY_MS = 250;

/** A poster's width over its height, as TMDB's artwork is cut. */
export const POSTER_ASPECT_RATIO = 10 / 15;

/** The round media options button next to an item's play button, in points. */
export const MEDIA_OPTIONS_BUTTON_SIZE = 48;

/** How opaque the poster's color is under that button's symbol. */
export const MEDIA_OPTIONS_BUTTON_FILL_OPACITY = 0.7;

/**
 * The row at the top of the Search screen on iOS: the Library and Discover
 * buttons, and the sort button, each in a SwiftUI host this high.
 */
export const SEARCH_TAB_ROW_HEIGHT = 40;

/** Room for the sort button's host, beside the tabs. */
export const SEARCH_SORT_BUTTON_WIDTH = 50;

/**
 * MMKV key for the collection type and server of each hidden singleton view
 * (Live TV, Collections, Playlists), which is what carries a hidden view over
 * when Jellyfin 12 changes its id.
 */
export const HIDDEN_LIBRARY_ORIGINS_STORAGE_KEY = "hiddenLibraryOrigins";

/**
 * The largest font scale a toast follows. It cannot scroll: on an iPhone SE its
 * longest messages fit at AX2 (2.14) and run off the screen from AX3 (2.64).
 * iOS goes up to 3.57 (AX5), Android to 2.
 */
export const TOAST_MAX_FONT_SCALE = 2.2;

/**
 * Duration of the transition animation for poster cards, in milliseconds.
 */
export const POSTER_IMAGE_TRANSITION_DURATION = 150;

/**
 * Duration of the transition animation for background images, in milliseconds.
 */
export const BACKGROUND_IMAGE_TRANSITION_DURATION = 300;

// The fade plays when an image arrives from the network. One already cached
// shows at once, so a page opened again or a card scrolled back into view does
// not fade in a second time.
export const POSTER_IMAGE_TRANSITION: ImageTransition = {
  duration: POSTER_IMAGE_TRANSITION_DURATION,
  skipOnCacheHit: "all",
};

export const BACKGROUND_IMAGE_TRANSITION: ImageTransition = {
  duration: BACKGROUND_IMAGE_TRANSITION_DURATION,
  skipOnCacheHit: "all",
};

// The Seerr slideshow on Android, as React Native's own Image did it there: an
// image from the network or the disk fades in, one still in memory shows at once.
export const SLIDESHOW_IMAGE_TRANSITION: ImageTransition = {
  duration: BACKGROUND_IMAGE_TRANSITION_DURATION,
  skipOnCacheHit: "memory",
};

/**
 * Width over height of an album or audiobook cover, and of anything else a
 * poster row draws that has no poster.
 */
export const SQUARE_ARTWORK_RATIO = 1;

/** Fades a list being left until the one a letter jump asked for is here. */
export const OUTGOING_LIST_OPACITY = 0.4;
