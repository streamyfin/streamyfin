export const DOWNLOAD_BITS_PER_BYTE = 8;
// Leave 10% room for the container and metadata in transcoded estimates.
export const DOWNLOAD_SIZE_OVERHEAD = 1.1;

/** What a conversion is asked for: a picture that fits this box, at most this many bits a second. */
export type DownloadQualityLevel = {
  maxWidth: number;
  maxHeight: number;
  bitrate: number;
};
// The conversions a download can ask for instead of the original, heaviest first. All three numbers
// go to the server: Jellyfin 10.11 to 13 drop a maximum height sent without a width, and then size
// the picture by the bitrate alone, 720 for a 480 asked at 2 Mb/s.
export const DOWNLOAD_QUALITY_LEVELS: readonly DownloadQualityLevel[] = [
  { maxWidth: 1920, maxHeight: 1080, bitrate: 8_000_000 },
  { maxWidth: 1280, maxHeight: 720, bitrate: 4_000_000 },
  { maxWidth: 854, maxHeight: 480, bitrate: 2_000_000 },
  { maxWidth: 640, maxHeight: 360, bitrate: 1_000_000 },
  { maxWidth: 426, maxHeight: 240, bitrate: 500_000 },
  { maxWidth: 256, maxHeight: 144, bitrate: 250_000 },
];
// How much of a level's height or width the original needs for that level to be offered. A film
// cropped to 1916x1036 is still 1080p; the closest two levels are 25% apart, so none passes for another.
export const DOWNLOAD_LEVEL_FIT_RATIO = 0.9;

// A direct download below this fraction of its source's Size was cut. Size is exact, but it is
// what the last library scan saw: a source replaced by a smaller file since then is whole.
export const DOWNLOAD_MIN_COMPLETION_FRACTION = 0.5;
// A transcode that ends between two fragments was cut when it lacks more than both of these.
// A runtime is the length of the source's longest track, which can outlast the picture and the
// one audio track a transcode keeps. Half is generous on purpose: a late cut that passes costs a
// new download, a whole file taken for a cut one is deleted at every attempt.
export const DOWNLOAD_MISSING_MEDIA_SECONDS = 5;
export const DOWNLOAD_MISSING_MEDIA_FRACTION = 0.5;
// Boxes looked at before a file is left unchecked, so that reading it cannot hold the JS thread
// for long. A film copied from a Blu-ray has a fragment, two boxes, for each second or so.
export const DOWNLOAD_MEDIA_MAX_BOXES = 40_000;
// The largest header loaded from a finished download. They are kilobytes; a damaged file can claim
// gigabytes, and running out of memory would kill the app at every launch.
export const DOWNLOAD_MEDIA_MAX_BOX_BYTES = 16 * 1024 * 1024;

// Names of what a download writes next to its video. The writer and the cleanup both go
// through the builders in providers/Downloads/utils.ts, so a rename cannot leave the cleanup
// looking for the old name.
export const DOWNLOAD_SUBTITLE_INFIX = "_subtitle_";
export const DOWNLOAD_TRICKPLAY_DIR_SUFFIX = "_trickplay";
// Android stages the transfer in `<destination>.part` and renames it once it is complete
// (PartialFile.kt). The native side owns the value; this mirrors it.
export const DOWNLOAD_PART_FILE_SUFFIX = ".part";
// Next to it, which file of the server those bytes are from. Same owner.
export const DOWNLOAD_PART_VALIDATOR_SUFFIX = ".part.validator";

// Longest a small file (subtitle, trickplay sheet, cover) is waited for when it goes through the
// app's own client, which has no limit by itself: a film's download waits for these files. On
// Android it counts the whole request, so it leaves a slow line time for a sheet of a few hundred KB.
export const FILE_DOWNLOAD_TIMEOUT_MS = 60_000;

// Longest the server is waited for when it is asked again where to download a title from. The
// request has no limit by itself, and the next comparison with the native queue waits for it. As
// long as for a small file: a server can probe the media before it answers.
export const DOWNLOAD_ADDRESS_TIMEOUT_MS = 60_000;

// A failed download's toast says why and what to do in two or three lines, more than the four
// seconds the Toaster gives a toast leave time to read.
export const DOWNLOAD_FAILURE_TOAST_DURATION_MS = 8000;

// A failed download's card stays in the list this long, so its error is seen before it goes.
export const FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS = 3000;

// Storage key of the downloads whose watch progress was saved while the server could not be
// reached, per user, waiting to be pushed (utils/offlineProgressQueue.ts).
export const OFFLINE_PROGRESS_PENDING_KEY = "offlineProgressPending";

// How long one offline progress sync may run before it is released, in ms: a request that never
// settles would otherwise keep the sync off until the app restarts (hooks/useOfflineProgressSync.ts).
export const OFFLINE_PROGRESS_SYNC_TIMEOUT_MS = 60_000;

// What the speed on a download card is averaged over. Progress comes in bursts, so a window much
// shorter than this reads a lull as a collapse, and a longer one is slow to show a real change.
export const DOWNLOAD_SPEED_WINDOW_MS = 15_000;
// The least time the window must span before the card shows a speed: one burst read over half a
// second would show a rate the download never keeps.
export const DOWNLOAD_SPEED_MIN_ELAPSED_MS = 2_000;
// How long a running download goes without progress before its card says so instead of keeping
// the last speed on screen.
export const DOWNLOAD_STALL_AFTER_MS = 15_000;
// Sanity cap on calculated download speed (1 GB/s): a rate above this indicates a bogus spike
// from a bad timestamp or byte jump and is discarded instead of shown.
export const DOWNLOAD_SPEED_MAX_BYTES_PER_SECOND = 1024 * 1024 * 1024;
// EMA smoothing weight (0-1) for download ETA estimates: lower values dampen jumpy remaining-time
// readings between bursts at the cost of slower reaction to real speed changes.
export const DOWNLOAD_ETA_EMA_ALPHA = 0.2;
// When raw ETA diverges from the smoothed EMA by more than this factor, snap to the current ETA
// so the card never shows an ETA that contradicts its displayed speed.
export const DOWNLOAD_ETA_EMA_RESET_RATIO = 2;
// How many direct-or-transcode checks the download sheet sends at once: enough to finish a season
// in seconds without queueing a burst of PlaybackInfo requests on the server.
export const DOWNLOAD_DECISION_CONCURRENCY = 3;
// How long the download sheet reuses a direct-or-transcode answer: long enough to flip between
// pickers without asking again, short enough to see a change on the server the next time it opens.
export const DOWNLOAD_DECISION_STALE_MS = 5 * 60_000;

// Height of the poster staged for the iOS download Live Activity, in points, so the pixels asked
// for follow the screen. iOS draws a grey box in place of an image taller than 192 points, 384
// pixels at 2x and 576 at 3x by its log, however small it is drawn. 150 stays under that once
// rounded up to the next IMAGE_SIZE_STEP_PX, and is sharp at the 90 points it is drawn at.
export const DOWNLOAD_LIVE_ACTIVITY_POSTER_HEIGHT = 150;

// Storage keys of the downloads store (providers/Downloads/store). Each record and each request
// has a key of its own, the prefix followed by its id, so a change writes that one entry instead
// of every download.
export const DOWNLOAD_STORE_KEY_PREFIX = "downloads.v3.";
export const DOWNLOAD_RECORD_KEY_PREFIX = `${DOWNLOAD_STORE_KEY_PREFIX}record.`;
export const DOWNLOAD_REQUEST_KEY_PREFIX = `${DOWNLOAD_STORE_KEY_PREFIX}request.`;
// The ids in the store, in the order they were added.
export const DOWNLOAD_STORE_INDEX_KEY = `${DOWNLOAD_STORE_KEY_PREFIX}index`;
// The single JSON every finished download was kept in before the store. It is read to carry them
// over, and never written: it stays as the backup.
export const LEGACY_DOWNLOADS_KEY = "downloads.v2.json";
// The downloads that version had in flight. They are only read and removed since, all of them at a
// sign-out: it holds their addresses.
export const LEGACY_PENDING_DOWNLOADS_KEY = "downloads.pending.v1.json";
// Set once the finished videos of that JSON are all in the store. One key per source: the pending
// downloads and the audio index are carried over on their own, each when the store starts to serve
// them.
export const DOWNLOAD_VIDEO_CARRIED_KEY = `${DOWNLOAD_STORE_KEY_PREFIX}carried.video`;
// The ids of the titles deleted or downloaded again before those videos were all carried over.
// Only there while a phone without room refuses the carry-over.
export const DOWNLOAD_VIDEO_SETTLED_KEY = `${DOWNLOAD_STORE_KEY_PREFIX}settled.video`;
// What native needs to download a title and its record does not say, one key per record
// (providers/Downloads/door/transferStore.ts). It holds the address, and so the user's token: it
// goes as soon as the title is finished, failed for good or removed.
export const DOWNLOAD_TRANSFER_KEY_PREFIX = `${DOWNLOAD_STORE_KEY_PREFIX}transfer.`;
// Set while the user has paused the queue, so that a pause outlives the app.
export const DOWNLOAD_QUEUE_PAUSED_KEY = `${DOWNLOAD_STORE_KEY_PREFIX}paused`;
// Set once the downloads that waited in the previous version are all in the store, next to
// DOWNLOAD_VIDEO_CARRIED_KEY for the finished ones.
export const DOWNLOAD_PENDING_CARRIED_KEY = `${DOWNLOAD_STORE_KEY_PREFIX}carried.pending`;

// How many downloads run at once in each lane (providers/Downloads/engine/lanes.ts), so that a
// long film does not hold back the music. One video at a time is what the native queue has always
// done. Three audio files is a starting point, not a measurement.
export const DOWNLOAD_LANE_LIMITS = { video: 1, audio: 3, cache: 1 } as const;

// How long a download waits before each new try when the network is there: quick at first, for a
// server that hiccuped, then at the steady interval below, for one that is down.
export const DOWNLOAD_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
export const DOWNLOAD_RETRY_INTERVAL_MS = 60_000;

// New tries in a row a cut transfer gets before it shows as failed. An original resumes where it
// stopped, so a try costs next to nothing.
export const DOWNLOAD_ORIGINAL_RETRY_LIMIT = 5;
// A conversion starts over each time: one that always breaks at the same place would download
// hundreds of megabytes, and make the server work, once per try.
export const DOWNLOAD_CONVERSION_RETRY_LIMIT = 1;
// A transfer breaks before the system says the network is gone. A cut this recent is put down to
// the network when that news comes, and costs the download nothing. An estimate, not measured.
export const DOWNLOAD_NETWORK_LOSS_GRACE_MS = 10_000;
