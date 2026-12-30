import { MAX_BITRATE_KEY } from "@/constants/Bitrate";

/**
 * Heartbeat cadence, in ms, for the periodic playback progress report. The
 * players tick once a second, but the server only needs the position often
 * enough for Now Playing and resume: pause, resume and seeks report on their
 * own in both players, and the JS player also reports track and mute changes
 * at once. Shared by the JS and native players so the server sees one cadence.
 */
export const PROGRESS_REPORT_INTERVAL = 10_000;

/**
 * Most items one Play All or Shuffle on a library page may queue. Every queued
 * item carries its media sources, which the players read to pick the audio
 * and subtitle tracks of the next one, so the request that builds the queue
 * grows with it and playback only starts once it has answered. A hundred
 * titles is several days of video; jellyfin-web stops at 300 with a lighter
 * payload.
 */
export const PLAY_QUEUE_MAX_ITEMS = 100;

/**
 * How long, in ms, the sessions page shows a repeat or shuffle mode it asked
 * another client for before that client has reported it. Two rounds of the
 * 5 s sessions poll: enough for a client that obeys to say so, and short
 * enough that one ignoring the command does not keep a state it never had.
 */
export const REMOTE_MODE_CONFIRM_TIMEOUT = 10_000;

// Bridge the gap between pushing the JS player route and mounting it.
// An old Stop must expire before it can close an unrelated player.
export const PENDING_STOP_TTL_MS = 3_000;

/**
 * How often, in ms, the stats overlay asks the server how far its transcode
 * has come. The player's own numbers refresh faster, but these cost a request
 * to /Sessions each time and move slowly.
 */
export const TRANSCODE_PROGRESS_POLL_INTERVAL = 5_000;

/**
 * Media time left when the next-episode countdown starts, in both players.
 * The JS countdown fill spans the same window, and the "Still watching?"
 * decision is taken once it opens.
 */
export const NEXT_EPISODE_COUNTDOWN_MS = 10_000;

/**
 * Longest one playback report may hold the native player's report queue, in
 * ms. Reports go out one at a time so the server sees them in order, and the
 * SDK client has no timeout of its own: without this, one request that never
 * settles would hold every later report, the Stop included.
 */
export const PLAYBACK_REPORT_TIMEOUT_MS = 15_000;

/**
 * How many times a Live TV stream's close goes out, and the wait before the
 * first retry, in ms, doubled before each later one. Jellyfin shares a
 * channel's stream between sessions and counts one reference per negotiation;
 * every close it handles takes one off. So a close is only sent again when no
 * answer came back, when it most likely never reached the server: one the
 * server answered, even with an error, took a reference off already.
 */
export const LIVE_STREAM_CLOSE_ATTEMPTS = 3;
export const LIVE_STREAM_CLOSE_RETRY_DELAY_MS = 2_000;

export type Bitrate = {
  key: string;
  value: number | undefined;
};

/**
 * The streaming caps, highest first: what a download is made at, what the
 * pickers of this device offer after Auto (`PLAYBACK_BITRATES`), and the
 * remote playback quality a receiver plays at. Max caps nothing. Each step is
 * about half the one above, so a stream Auto brings down loses one step. At
 * 40 Mb/s Jellyfin still converts a 4K or 8K file to H.264 in 4K (measured on
 * 10.11, 12.4 and 13); at 20 Mb/s it answers in 1440p.
 */
export const BITRATES: Bitrate[] = [
  { key: MAX_BITRATE_KEY, value: undefined },
  { key: "120 Mb/s", value: 120_000_000 },
  { key: "80 Mb/s", value: 80_000_000 },
  { key: "40 Mb/s", value: 40_000_000 },
  { key: "20 Mb/s", value: 20_000_000 },
  { key: "8 Mb/s", value: 8_000_000 },
  { key: "4 Mb/s", value: 4_000_000 },
  { key: "2 Mb/s", value: 2_000_000 },
  { key: "1 Mb/s", value: 1_000_000 },
  { key: "500 Kb/s", value: 500_000 },
  { key: "250 Kb/s", value: 250_000 },
];

/**
 * How long, in ms, a volume step a server sent keeps being the starting point
 * of the next one. A step sets the system volume asynchronously: a second one
 * that read the volume meanwhile would find the old value and add nothing.
 * After this quiet time the next step reads the volume again, which the keys
 * may have moved.
 */
export const REMOTE_VOLUME_STEP_SETTLE_MS = 1000;

/**
 * How long, in ms, the volume swipe keeps the system volume indicator away
 * once it ends, so the swipe's last change does not bring the indicator up as
 * it ends.
 */
export const VOLUME_SWIPE_INDICATOR_RELEASE_MS = 500;

/**
 * How long, in ms, a new native player waits for one that is closing to be
 * gone. iOS refuses to present a player until the previous one's
 * cross-dissolve has ended, a few hundred ms after it emitted onDismiss, and
 * a play request can land in between (Sentry REACT-NATIVE-BR). Past this,
 * the present goes ahead and its refusal is reported.
 */
export const NATIVE_PLAYER_CLOSE_WAIT_MS = 2_000;

/** How often, in ms, that wait checks whether the closing player is gone. */
export const NATIVE_PLAYER_CLOSE_POLL_MS = 50;

/**
 * Where the subtitle prefetch keeps its files under Paths.cache (emptied for
 * every new player), and how long after a cancelled transfer its staging file
 * is swept once more.
 */
export const SUBTITLE_PREFETCH_CACHE_DIR = "subtitles";
export const SUBTITLE_PREFETCH_LATE_SWEEP_MS = 60_000;

/** Where the TV keeps the subtitles downloaded from OpenSubtitles, under Paths.cache. */
export const SAVED_SUBTITLES_CACHE_DIR = "streamyfin-subtitles";

/**
 * Budgets, in ms, for background sidecar subtitle downloads. The total budget
 * bounds the next-episode warm's run. The per-subtitle cap bounds each
 * download in the warm and in the coordinator's post-start delivery, stopping
 * one dead sidecar from starving the rest. Nothing on the path from play tap
 * to first frame waits on either, so both can stay generous for first-time
 * server-side subtitle extraction.
 */
export const SUBTITLE_BACKGROUND_BUDGET_MS = 20_000;
export const SUBTITLE_BACKGROUND_PER_SUBTITLE_MS = 10_000;

/**
 * How long a remote skip starts from the place the last seek asked for rather
 * than from the position the player reports. Long enough for a SyncPlay
 * group's round trip, short enough that what played since does not show.
 */
export const REMOTE_SEEK_SETTLE_MS = 3_000;

/**
 * The query families that show watch progress, refetched after the server's
 * played state changed under them: by a stop report, a pull to refresh, or
 * offline progress being pushed once the connection is back.
 */
export const PLAYBACK_PROGRESS_QUERY_KEYS: readonly (readonly string[])[] = [
  ["item"],
  ["resumeItems"],
  ["continueWatching"],
  ["nextUp-all"],
  ["nextUp"],
  ["episodes"],
  ["seasons"],
  ["series"],
  ["AllEpisodes"],
  ["home"],
  ["downloadedItems"],
  // A similar-items row shows each poster's watched state, and its list
  // never goes stale by itself.
  ["similarItems"],
  // The Streamystats rows' posters, which show watched state too.
  ["streamystats", "watchlist"],
  ["streamystats", "recommendations", "items"],
];

/**
 * First index given to an audio track only the player found, far above any
 * index a server gives its streams. withPlayerAudioTracks numbers such tracks
 * from here, and serverAudioIndex keeps every index from here up out of what
 * the server is asked for.
 */
export const PLAYER_AUDIO_INDEX_BASE = 1000;

/**
 * How long, in ms, a Play press may take before the button shows it is starting. Auto quality's speed test, the
 * server's PlaybackInfo and the player's present take from a tenth of a second to several seconds; a start under
 * this looks the same as before.
 */
export const PLAY_STARTING_DELAY = 250;

/**
 * How long, in ms, a Play press waits for the page's complete item before the player fetches it itself. A slow
 * server answers in 2 to 4 s; past this the page's request is failing and retrying, or stuck.
 */
export const PLAY_ITEM_WAIT_LIMIT = 5000;

/** How dim the Play button is while its press is starting. */
export const PLAY_STARTING_OPACITY = 0.6;

/** How long, in ms, the light band takes to cross the Play button and come back while its press is starting. */
export const PLAY_STARTING_SWEEP_DURATION = 1400;

/**
 * HEVC level 5.1 as Jellyfin counts it (level_idc). The mpv profile never
 * claims less: it is what every device was promised before the device was asked.
 */
export const MIN_HEVC_LEVEL = 153;

/** HEVC level 5.2, the last one whose pictures all fit a 4K decoder. */
export const MAX_4K_HEVC_LEVEL = 156;

/**
 * The widest a 4K picture gets (DCI), and the tallest at that width in the levels
 * under 6. Past the width, a device is asked if it decodes 8K.
 */
export const MAX_4K_WIDTH = 4096;
export const MAX_4K_HEIGHT = 2304;

/** The side of a square with as many pixels as the largest 4K picture. */
export const MAX_4K_SQUARE = 3072;

/** The width of an 8K picture shot upright. */
export const UPRIGHT_8K_WIDTH = 4320;

/**
 * From how far past the rate a decoder takes a file counts as too fast, in fps:
 * Jellyfin reads a file's average rate, a hair over 30 for a phone's recording at 30.
 */
export const FRAME_RATE_MARGIN = 0.5;

/** The box an 8K picture is converted into. */
export const CONVERTED_8K_SIZE = 3840;

/** The highest level number of an AV1 file: in 8K, HEVC is at 180 or more. */
export const MAX_AV1_LEVEL = 31;

/**
 * How an Android phone hands decoded frames to the screen until the user picks:
 * by copying them, as it always did. Direct decoding has not been measured on a
 * real phone yet, and it brings HDR down to 8 bits.
 */
export const DEFAULT_MPV_HWDEC_MODE = "copy";

/**
 * The PCM sound mpv plays as it is in a video, by the names Jellyfin gives it.
 * It names PCM by its sample format: a bare "pcm" matches no file. The first
 * seven are what cameras, recorders and Blu-ray rips write, the last one is the
 * sound of an M2TS file.
 */
export const MPV_PCM_AUDIO_CODECS: readonly string[] = [
  "pcm_s16le",
  "pcm_s16be",
  "pcm_s24le",
  "pcm_s24be",
  "pcm_s32le",
  "pcm_s32be",
  "pcm_f32le",
  "pcm_bluray",
];

/**
 * How often, in ms, the player re-reads the clock for its "ends at" time, which
 * moves on while playback is paused.
 */
export const FINISH_TIME_REFRESH_MS = 1_000;
