/**
 * The most rows of a list the audio screen is sent at once, around the one it shows. A queue has no limit, and the
 * whole config goes out again at each change, every second while a sleep timer runs. The panel asks for the rows past
 * an edge as it nears it (LIST_EDGE_THRESHOLD in PlayerConstants.kt).
 */
export const AUDIO_PLAYER_LIST_WINDOW = 400;

/** A list row's image, in points, which its request is sized from (LIST_IMAGE_DP in PlayerConstants.kt, listImageSize in PlayerConstants.swift). */
export const AUDIO_PLAYER_LIST_IMAGE_SIZE = 40;

/** How long a playlist's row keeps the check of a track just added to it before the panel closes: the time to see it. */
export const AUDIO_PLAYER_PLAYLIST_ADDED_SHOWN_MS = 1000;
