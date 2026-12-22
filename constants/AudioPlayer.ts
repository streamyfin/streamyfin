/**
 * The most rows of a list the audio screen is sent at once, around the one it shows. A queue has no limit, and the
 * whole config goes out again at each change, every second while a sleep timer runs. The panel asks for the rows past
 * an edge as it nears it (LIST_EDGE_THRESHOLD in PlayerConstants.kt).
 */
export const AUDIO_PLAYER_LIST_WINDOW = 400;
