export const TV_THEME_VOLUME = 0.3;
export const TV_THEME_FADE_IN_MS = 2000;
export const TV_THEME_FADE_OUT_MS = 1000;
export const TV_THEME_FADE_STEP_MS = 50;
export const TV_THEME_CACHE_MS = 5 * 60 * 1000;
export const TV_THEME_MAX_BITRATE = 140_000_000;
/**
 * How long the theme waits after a video closes. The player gives the audio
 * session back once its screen has faded out, about 0.6 s after it said it
 * closed, and cuts whatever took the session before that.
 */
export const TV_THEME_AFTER_VIDEO_MS = 1500;
