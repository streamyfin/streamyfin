/**
 * Streaming quality: the two choices that carry no bitrate of their own, and
 * how Auto measures one, the way jellyfin-web's bitrate test does.
 */

/** The quality measured on the connection to the server, the default. */
export const AUTO_BITRATE_KEY = "Auto";

/** The quality that sets no cap at all. */
export const MAX_BITRATE_KEY = "Max";

/**
 * Auto and Max in a play request, the player's route and its quality menu,
 * where a quality is otherwise a bitrate in bit/s. A request that names none
 * plays at the default quality. The players measure Auto before asking the
 * server for a stream, which never sees either.
 */
export const AUTO_BITRATE_VALUE = "auto";
export const MAX_BITRATE_VALUE = "max";

/**
 * The native player's quality menu hands back the index of the entry picked,
 * and the bitrate is that index: Max and Auto, which have none, take two that
 * no bitrate can be.
 */
export const NATIVE_MAX_QUALITY_INDEX = -1;
export const NATIVE_AUTO_QUALITY_INDEX = -2;

/**
 * How a player's quality menu follows the file, as jellyfin-web's does: caps
 * well over the video's bitrate are left out. A video in one of these codecs, up
 * to this bitrate, counts for more, as a transcode of it to H.264 needs more.
 */
export const EFFICIENT_VIDEO_CODECS: readonly string[] = ["hevc", "av1", "vp9"];
export const EFFICIENT_VIDEO_MAX_BITRATE = 20_000_000;
export const EFFICIENT_VIDEO_FACTOR = 1.5;

/** The server's speed test: it answers with as many bytes as it is asked. */
export const BITRATE_TEST_PATH = "/Playback/BitrateTest";

/** Sent with every speed test, so no cache on the way answers in its place. */
export const BITRATE_TEST_CACHE_CONTROL = "no-cache, no-store";

/**
 * How long a detected bitrate is used before the server is measured again,
 * unless the settings say otherwise.
 */
export const BITRATE_DETECTION_TTL_MS = 60 * 60 * 1000;

/**
 * Seconds short of the end of a file that the player's cache may stop at for
 * its stream to count as downloaded. A swap over a stream still downloading
 * keeps Auto's measure before; past that, the link is free to measure.
 */
export const AUTO_STREAM_CACHED_TO_END_SLACK_SECONDS = 2;

/**
 * How long a detection that measured nothing is remembered, so the plays
 * after it do not each wait on the same failed tests and their timeouts.
 */
export const BITRATE_DETECTION_RETRY_MS = 2 * 60 * 1000;

/**
 * How long each request of a detection may take, the body of a speed test
 * included: playback waits on it. A speed test whose body is still coming then
 * is measured on what has arrived, one whose headers have not has failed.
 */
export const BITRATE_REQUEST_TIMEOUT_MS = 5_000;

/**
 * The speed tests, run in order: the size each downloads, and the rate in
 * bit/s under which the detection ends there instead of measuring a link that
 * slow with a larger download.
 */
export const BITRATE_TESTS = [
  { bytes: 500_000, stopBelow: 500_000 },
  { bytes: 1_000_000, stopBelow: 20_000_000 },
  { bytes: 3_000_000, stopBelow: 50_000_000 },
] as const;

/** The share of the measured rate a stream may take: the link varies. */
export const DETECTED_BITRATE_RATIO = 0.7;

/**
 * MMKV key of Auto's last measures, per server address and per network, so a
 * launch on a network measured lately does not measure it again.
 */
export const AUTO_BITRATE_MEASURES_STORAGE_KEY = "autoBitrateMeasures";

/** The shares of the measured speed the Auto settings offer. */
export const AUTO_BITRATE_RATIO_CHOICES = [0.5, 0.6, 0.7, 0.8, 0.9] as const;

/**
 * How long a measure may be used, in minutes, as the Auto settings offer it:
 * the durations the inactivity timeout already names.
 */
export const AUTO_BITRATE_TTL_CHOICES = [15, 30, 60, 240, 1440] as const;

/** The floors in the server's network the Auto settings offer; 0 is none. */
export const AUTO_BITRATE_IN_NETWORK_MIN_CHOICES = [
  0, 40_000_000, 80_000_000, 140_000_000, 200_000_000,
] as const;

/** The server reads the bitrate it is asked for as a 32 bit integer. */
export const MAX_DETECTED_BITRATE = 2_147_483_647;

/**
 * The least a client in the server's own network is given: a test of a few
 * megabytes is over before a local network gets up to speed.
 */
export const IN_NETWORK_MIN_BITRATE = 140_000_000;

/**
 * Auto during playback (`utils/adaptiveAuto.ts`). A stream that stalls this
 * long within the window, or whose cache stays this low, is asked again at
 * what the link carried; none of it counts during the grace that follows a
 * start, a stream swap or a seek, nor near the end of a file, where the
 * cache empties by itself.
 */
export const ADAPTIVE_STALL_BUDGET_MS = 2_000;
export const ADAPTIVE_STALL_WINDOW_MS = 60_000;
export const ADAPTIVE_LOW_CACHE_SECONDS = 2;
export const ADAPTIVE_LOW_CACHE_MS = 3_000;
export const ADAPTIVE_GRACE_MS = 5_000;
/**
 * How long a start, or the load of a seek, may go without an image before Auto
 * asks for a lower stream. Above the 11 seconds the slowest exact start measured
 * on a TV took. Not for a transcode, whose first image can take the server
 * longer than this. A seek whose media comes in slowly is not waited for.
 */
export const ADAPTIVE_START_BUDGET_MS = 15_000;
/**
 * How far the end of the cache moves after a seek landed before media counts as
 * received: until then, a player that runs out of cache still waits for the seek.
 */
export const ADAPTIVE_LANDING_MARGIN_SECONDS = 0.5;
/** How often a stall is looked at while it lasts: the player sends nothing meanwhile. */
export const ADAPTIVE_STALL_CHECK_MS = 1_000;
export const ADAPTIVE_END_MARGIN_SECONDS = 15;

/**
 * What the link carried is read from how the cache grew over this window, the
 * part after the cache was last full: a full cache reads no faster than it
 * plays. A shorter span says too little.
 */
export const ADAPTIVE_THROUGHPUT_WINDOW_MS = 20_000;
export const ADAPTIVE_THROUGHPUT_MIN_SPAN_MS = 5_000;
/** The share of its target from which the cache counts as full. */
export const ADAPTIVE_FULL_CACHE_SHARE = 0.9;
/** How far ahead the player reads when the settings do not say: mpv's default here. */
export const ADAPTIVE_CACHE_TARGET_SECONDS = 10;

/**
 * A step down lowers the bitrate by a tenth at least. Without a reading of the
 * link it takes the cap under three quarters of the bitrate; it never goes
 * under the lowest cap.
 */
export const ADAPTIVE_MIN_STEP = 0.9;
export const ADAPTIVE_STEP_DOWN_FACTOR = 0.75;
export const ADAPTIVE_MIN_BITRATE = 250_000;
/**
 * The caps a step down without a reading takes, highest first. Not the ones the
 * pickers offer (`BITRATES`): theirs lie close together, and each step stops the
 * picture for a new stream. A start is lowered once, so that step has to be deep.
 */
export const ADAPTIVE_BLIND_CAPS = [
  8_000_000,
  4_000_000,
  2_000_000,
  1_000_000,
  500_000,
  ADAPTIVE_MIN_BITRATE,
] as const;

/**
 * A stream under the bitrate Auto started at is measured again once it played
 * this long without a stall, with its cache this full, so the measure has the
 * link to itself. It steps up when the measure allows half as much again;
 * otherwise the next measure waits twice as long, up to the maximum.
 */
export const ADAPTIVE_PROBE_AFTER_MS = 2 * 60_000;
export const ADAPTIVE_PROBE_MAX_DELAY_MS = 30 * 60_000;
/** A lower stream that could not start is asked for again after this. */
export const ADAPTIVE_RETRY_AFTER_FAILURE_MS = 30_000;
export const ADAPTIVE_PROBE_CACHE_SHARE = 0.8;
export const ADAPTIVE_STEP_UP_MARGIN = 1.5;
