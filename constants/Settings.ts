/**
 * The settings screens of the phone, and at the end the TV's.
 *
 * From this system text size a row puts its control under its title rather
 * than beside it: past it, a title and a value side by side leave each other
 * a column a few letters wide. 1.5 is past the largest standard iOS size
 * (about 1.35) and halfway up Android's range, so only the larger sizes stack.
 */
export const SETTINGS_ROW_STACKS_FROM_FONT_SCALE = 1.5;

/**
 * How far the lock of a mention grows with the system's text. The text next to
 * it has no such bound and goes to about 3.6 times its size on iOS: a lock
 * that followed all the way would take the width a long word needs, and cut
 * "l'administrateur" on a phone. 1.75 leaves it whole down to 375 pt.
 */
export const SETTINGS_LOCK_MAX_FONT_SCALE = 1.75;

/** The space between two groups of a settings page, the same for every group (#1691). */
export const SETTINGS_GROUP_GAP = 24;

/** The space kept between the keyboard and the message it would have covered. */
export const SETTINGS_KEYBOARD_GAP = 12;

/**
 * The search of the settings starts at this many letters: one alone is in
 * nearly every title.
 */
export const SETTINGS_SEARCH_MIN_LENGTH = 2;

/** How long the typing rests before the settings are searched: a result mounts its real row. */
export const SETTINGS_SEARCH_DEBOUNCE_MS = 200;

/** How much a settings row of the TV grows under the focus: a list of rows has little room. */
export const TV_SETTINGS_FOCUS_SCALE = 1.02;

/**
 * The share of the TV screen the panel on the left takes, the rows have the
 * rest. At 40%, its explanations broke into too many short lines.
 */
export const TV_SETTINGS_PANEL_WIDTH = "50%";

/** Where the panel and the rows of a TV page start on Android TV, under its tab bar. */
export const TV_SETTINGS_CONTENT_TOP = 120;
