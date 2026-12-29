import { Platform } from "react-native";

/** The mini player: the bar docked at the bottom of each tab. Layout points. */

/** The progress line along the bar's top edge. */
export const MINI_PLAYER_PROGRESS_HEIGHT = 3;
/** The row under it: artwork, title, buttons. */
export const MINI_PLAYER_ROW_HEIGHT = 64;
export const MINI_PLAYER_HEIGHT =
  MINI_PLAYER_PROGRESS_HEIGHT + MINI_PLAYER_ROW_HEIGHT;

/**
 * With an iPad's tabs at the top nothing holds the bar at the bottom: it
 * floats there, centered, no wider than a hand reaches across. The app keeps
 * them at the bottom, where the bar docks to them as on a phone: this is for a
 * build or a Mac where they stay at the top.
 */
export const MINI_PLAYER_PAD_WIDTH = 560;
export const MINI_PLAYER_PAD_BOTTOM = 28;
export const MINI_PLAYER_PAD_RADIUS = 16;
/**
 * What a tab's bottom inset has over the window's once the tabs are at the
 * bottom, at least: they take 52 or more, a home indicator read late 20.
 */
export const MINI_PLAYER_PAD_TABS_MIN_HEIGHT = 40;
/**
 * How long the bar waits for iOS to count an iPad's tabs in the tab's inset
 * before it floats: that takes 150 to 200 ms at launch on a debug build. Past
 * it the tabs are not at the bottom after all, and a bar that never comes
 * would leave no way to the player.
 */
export const MINI_PLAYER_PLACE_WAIT_MS = 1000;
/** Beside a couched iPad's tabs from iPadOS 26: the height of their capsule. */
export const MINI_PLAYER_BESIDE_HEIGHT = 62;
/** What a window narrower than the bar keeps on each side of it. */
export const MINI_PLAYER_PAD_SIDE_MARGIN = 16;

/** The artwork's side, which the image request is sized from too. */
export const MINI_PLAYER_ARTWORK_SIZE = 44;
export const MINI_PLAYER_ARTWORK_RADIUS = 6;
/** A film's poster, as tall as the artwork. */
export const MINI_PLAYER_POSTER_WIDTH = 30;
export const MINI_PLAYER_POSTER_RADIUS = 4;

/** A button's width, as tall as the row: the smallest target each platform asks for. */
export const MINI_PLAYER_BUTTON_SIZE = Platform.OS === "android" ? 48 : 44;
/** The buttons' own padding makes up the difference on their side. */
export const MINI_PLAYER_PADDING_LEFT = 16;
export const MINI_PLAYER_PADDING_RIGHT = 8;
export const MINI_PLAYER_GAP = 12;
/** With the cross at its start, the row tightens to leave the title its room. */
export const MINI_PLAYER_CLOSE_PADDING_LEFT = 4;
export const MINI_PLAYER_CLOSE_GAP = 8;
/** What the artwork keeps on top of that gap before the title. */
export const MINI_PLAYER_CLOSE_ARTWORK_MARGIN = 4;

/**
 * The row keeps its height, so its text follows the system's size up to here:
 * the title and the line take 54 of its 64.
 */
export const MINI_PLAYER_MAX_FONT_SCALE = 1.5;

/**
 * CIELAB lightness (L*) of the surface, from the artwork's color: lighter than
 * the full screen player's, since it lies against a black page.
 */
export const MINI_PLAYER_TINT_TONES = { top: 25, bottom: 15 } as const;

/** How far a finger goes, or how fast in points a second, for a swipe to count. */
export const MINI_PLAYER_SWIPE_DISTANCE = 80;
export const MINI_PLAYER_SWIPE_VELOCITY = 1000;

/**
 * How far a swipe on the title goes to change track: less than half of the
 * narrowest title, 132 on a 360 wide phone with the cross.
 */
export const MINI_PLAYER_TRACK_SWIPE_DISTANCE = 60;
/** How long the title takes to leave, or to come back, once the finger lifts. */
export const MINI_PLAYER_TRACK_SWIPE_SETTLE_MS = 180;
/** With no next track, the title goes this many times less far than the finger. */
export const MINI_PLAYER_TRACK_SWIPE_RESIST = 3;

/**
 * How often the progress line asks where a film on the TV is: no event comes
 * while its position alone moves.
 */
export const MINI_PLAYER_REMOTE_POSITION_POLL_MS = 1000;

/**
 * How long a pause nobody asked for on the bar lasts before the play button is
 * named after it: longer than a screen reader's voice naming the button, which
 * pauses a book on Android. Twin: SPOKEN_PAUSE_DELAY_MS in PlayerConstants.kt.
 */
export const SPOKEN_PAUSE_DELAY_MS = 3000;
