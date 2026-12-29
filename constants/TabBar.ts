/**
 * The capsule iPadOS 26 draws the tabs in. The system makes it as wide as its
 * labels and nothing else widens it, so its labels get unbreakable spaces on
 * each side (`utils/tabs/tabLabelPad.ts`). Layout points, measured on an iPad
 * Pro 11 with iOS 27.3: the system gives none of them.
 */

/** The first iOS that leaves a shortened tab bar alone. `TabBarPlacement.swift` checks for the same one. */
export const TAB_BAR_SHORTENS_FROM_IOS = 27;

/** Beside the capsule: 10 before it, 8 up to the search tab, 62 for that one, 10 after. */
export const TAB_CAPSULE_SIDE_ROOM = 90;
/**
 * What the capsule adds to its labels: each of the three cases is as wide as
 * the widest label plus 40, they overlap by 16, and the capsule has 4 more on
 * each side. Three labels of 199 make a capsule of 693.
 */
export const TAB_CAPSULE_CHROME = 96;
/** An unbreakable space: 48 of them widen a label by 137. */
export const TAB_LABEL_NBSP_WIDTH = 2.85;
/** A sign of a label: the 13 of "Strona główna" are 70 wide. */
export const TAB_LABEL_UNIT_WIDTH = 5.4;
/** Kept free: the widths above are measures, and a cut label is worse than a short capsule. */
export const TAB_CAPSULE_SPARE = 10;
/** The longest label seen whole. Past it the capsule keeps its own width. */
export const TAB_LABEL_MAX_UNITS = 13;
