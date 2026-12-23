/** The player beside the page on a couched iPad. Layout points. Native draws the panel: PlayerConstants.swift. */

export const PLAYER_PANEL_WIDTH = 400;
/** What the panel, and the mini player beside the tabs, keep from the window's right edge. */
export const PLAYER_PANEL_MARGIN = 10;
/** What the page and the tab bar give up at their right. */
export const PLAYER_PANEL_RESERVE = PLAYER_PANEL_WIDTH + PLAYER_PANEL_MARGIN;
export const PLAYER_PANEL_RADIUS = 16;
/** How long the native panel slides in and out, ms. */
export const PLAYER_PANEL_SLIDE_MS = 300;
/** The narrowest page left beside the panel: an iPad mini couched, 1133 wide, leaves 723. */
export const PLAYER_PANEL_MIN_PAGE_WIDTH = 700;
/** Where the phone keeps whether the user left the panel open. */
export const PLAYER_PANEL_PINNED_KEY = "playerPanelPinned";
