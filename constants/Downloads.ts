export const DOWNLOAD_TICKS_PER_SECOND = 10_000_000;
export const DOWNLOAD_BITS_PER_BYTE = 8;
// Leave 10% room for the container and metadata in transcoded estimates.
export const DOWNLOAD_SIZE_OVERHEAD = 1.1;
// A finished direct download below this fraction of the source's real Size
// ended early (the transfer was cut), rather than being a complete file. It is
// deliberately lenient: the Size is exact, so anything complete weighs all of
// it.
export const DOWNLOAD_MIN_COMPLETION_FRACTION = 0.5;

// The largest box of a downloaded MP4 the completeness probe reads whole
// (utils/downloadedMedia.ts). The movie and fragment headers are kilobytes;
// media payload is never read, and a box bigger than this is either payload
// or a malformed header, so it is refused instead of loaded into memory.
export const DOWNLOAD_MEDIA_PROBE_MAX_BOX_BYTES = 16 * 1024 * 1024;
// How many boxes the probe walks before giving up. A real fragmented file has
// one moof/mdat pair per few seconds of media (thousands for a long movie);
// only a malformed file - millions of 8-byte boxes - could reach this, and
// giving up keeps a corrupt download from stalling the relaunch.
export const DOWNLOAD_MEDIA_PROBE_MAX_BOXES = 100_000;
// How far short of the item's runtime a downloaded file's own fragment
// timeline may end and still count as complete. The timeline is exact, but a
// runtime from the server is rounded, and the last fragment's samples may be
// a frame or two beyond what it reports; a file this close to the end plays
// to the end.
export const DOWNLOAD_MEDIA_PROBE_DURATION_TOLERANCE_SECONDS = 5;

// Names of what a download writes next to its video. The writer and the cleanup both go
// through the builders in providers/Downloads/utils.ts, so a rename cannot leave the cleanup
// looking for the old name.
export const DOWNLOAD_SUBTITLE_INFIX = "_subtitle_";
export const DOWNLOAD_TRICKPLAY_DIR_SUFFIX = "_trickplay";
// Android stages the transfer in `<destination>.part` and renames it once it is complete
// (OkHttpDownloadManager.kt). The native side owns the value; this mirrors it.
export const DOWNLOAD_PART_FILE_SUFFIX = ".part";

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
