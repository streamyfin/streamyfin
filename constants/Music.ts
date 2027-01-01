/**
 * Which server gain evens out the loudness of music tracks. `album` keeps the
 * level differences inside an album and falls back to `track` when the album
 * has no gain; `track` falls back to leaving the track alone.
 */
export const MUSIC_NORMALIZATION_MODES = ["off", "track", "album"] as const;
export type MusicNormalizationMode = (typeof MUSIC_NORMALIZATION_MODES)[number];

/**
 * Off, so an update does not make everyone's music quieter: almost every gain
 * is negative, since the server levels to -18 LUFS and most masters are louder.
 */
export const DEFAULT_MUSIC_NORMALIZATION_MODE: MusicNormalizationMode = "off";

/**
 * Ceiling on the linear gain applied to a track. The player volume cannot
 * amplify, and a gain above 1 would clip a full scale master anyway, so a
 * track the server wants louder plays untouched instead.
 */
export const MUSIC_NORMALIZATION_MAX_VOLUME = 1;

/**
 * Most songs Play all, Shuffle and a tapped song queue from a music library or
 * folder. Each one is a full item the request has to carry before playback can
 * start, and a library can hold tens of thousands. Shuffle lets the server pick
 * them, so the cap draws a random sample of everything below the folder instead
 * of shuffling its first page. jellyfin-web stops at 300.
 */
export const MUSIC_PLAY_QUEUE_MAX_ITEMS = 500;

/**
 * How long a tapped song waits for the part of its list the screen has not
 * loaded yet. Past it, the song plays on through the loaded part only.
 */
export const MUSIC_TAP_QUEUE_TIMEOUT_MS = 1_500;

/**
 * How a jump to a letter looks for it in the Songs tab: this many single titles
 * at a time, until the titles left to read are few enough for one request. Four
 * rounds or less for 20,000 songs.
 */
export const MUSIC_LETTER_JUMP_PROBES = 3;
export const MUSIC_LETTER_JUMP_WINDOW = 100;

/** Fewest subfolders for which a music folder shows the letters beside them. */
export const MUSIC_FOLDER_LETTERS_MIN = 20;

/** Storage key: whether a music folder's Play all and Shuffle reach into its subfolders. */
export const MUSIC_FOLDER_INCLUDE_SUBFOLDERS_KEY =
  "music_folder_include_subfolders";

/** Storage key: how the Playlists tab is sorted, and whether it shows covers. */
export const MUSIC_PLAYLISTS_VIEW_KEY = "music_playlists_view";

/** MMKV key of the index of stored tracks: user downloads and the look-ahead cache. */
export const AUDIO_STORAGE_INDEX_KEY = "audio_storage.v1.json";

/**
 * MMKV key, before its id, of what a downloaded song is: its title, its album. A key per song,
 * so a download writes one song and not the whole list again.
 */
export const AUDIO_STORAGE_SONG_KEY_PREFIX = "audio_storage.song.";

/** Songs asked for at once when the details of older downloads are read from the server. */
export const MUSIC_DOWNLOAD_DETAILS_BATCH = 100;

/** How many upcoming songs the music cache can fetch ahead, as its settings offer. */
export const MUSIC_LOOKAHEAD_COUNTS = [1, 2, 3, 5] as const;

/** The music cache's size limits its settings offer, in megabytes. */
export const MUSIC_CACHE_SIZES_MB = [100, 250, 500, 1024, 2048] as const;

/**
 * The share of the audio cache that the songs, or the book part, fetched ahead
 * may fill together. The cache drops its oldest files first: one file past its
 * whole size pushes out every other, then itself. The other half keeps what
 * plays now.
 */
export const AUDIO_LOOKAHEAD_CACHE_SHARE = 0.5;

/**
 * Seconds into a track past which Previous goes back to its start rather than
 * to the track before, on the phone and on a Cast receiver, as most players do.
 */
export const PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS = 3;

/**
 * A track the phone's player finished within this much of its end, at the end
 * of its queue, counts as played to the end: Play starts it again from its top.
 * Further back, a seek after the end moved it, and Play goes on from there. The
 * receiver keeps the same margin, MUSIC_CAST_RESUME_END_MARGIN_SECONDS.
 */
export const MUSIC_RESUME_END_MARGIN_SECONDS = 2;

/**
 * CIELAB lightness (L*) of a playlist page behind its cover, from the cover's
 * color, on its way to black. White text keeps a contrast of 5 on the lightest.
 */
export const MUSIC_COVER_TINT_TONES = { top: 42, bottom: 18 } as const;

/**
 * The toast that says a song's download broke off. One id: an album whose songs
 * fail together says it once.
 */
export const MUSIC_DOWNLOAD_FAILED_TOAST_ID = "music-download-failed";
