/**
 * Jellyfin session client name the Streamyfin Cast receiver reports, kept
 * from the Jellyfin receiver it forks. The server keys a session on client +
 * device + user, so a stop reported on the receiver's behalf has to use this
 * exact name.
 */
export const JELLYFIN_RECEIVER_CLIENT = "Chromecast";

/**
 * Auto's ceiling, in bit/s, on a Chromecast stick, the model name the Cast SDK
 * gives it. Above it the server copies a high-bitrate film into HLS segments
 * cut at its keyframes, up to 25 MB each, and the stick freezes before each one
 * of 16 MB or more, then errors, however fast its link measures: its player
 * keeps about 30 MB of video. Transcoded, in 3 s segments, the same film plays
 * at 7, 9 and 10 Mb/s, but never started from its beginning at 8 (3rd
 * generation, Sintel, 17/11/2026). The lower value also sends more films to a
 * transcode than to a copy. A quality picked by hand for the receiver passes it.
 */
export const CHROMECAST_STICK_MODEL = "Chromecast";
export const CHROMECAST_STICK_AUTO_MAX_BITRATE = 7_000_000;

/**
 * Name handed to the receiver for a TV whose Cast name it cannot take, followed
 * by this many characters from the end of the Cast device id, so two such TVs
 * do not share one DeviceId on the server.
 */
export const RECEIVER_FALLBACK_NAME = "Chromecast";
export const RECEIVER_FALLBACK_ID_LENGTH = 8;

/**
 * The error the Cast engine reports when the receiver stops on a playback error, word for word as CastEngine.kt
 * (PLAYBACK_ERROR) and CastEngine.swift (playbackError) send it. Its other errors leave the TV playing.
 */
export const RECEIVER_PLAYBACK_ERROR =
  "The receiver stopped on a playback error";

/**
 * How the receiver begins its answer to a command it does not know, the command's name after it: a receiver older
 * than a command answers it so. Never about a load, as every receiver knows PlayNow. ReceiverProtocol.kt
 * (UNKNOWN_COMMAND) and ReceiverProtocol.swift (unknownCommand) read the same text.
 */
export const RECEIVER_UNKNOWN_COMMAND = "Unknown command: ";

/**
 * Bitrate cap, in bit/s, sent when the user picked none ("Max", or music): the
 * ceiling the receiver puts on its own bandwidth measurement, which it skips
 * once it has a cap. The receiver keeps the last cap it was given for as long
 * as its app runs, so a message that leaves maxBitrate out never lifts an
 * earlier cap; every message states one instead.
 */
export const RECEIVER_UNCAPPED_BITRATE = 120_000_000;

/**
 * Receivers the remote quality settings remember, the latest first: a connection
 * adds one, and the oldest leaves the list, with its own quality, past this many.
 */
export const REMOTE_QUALITY_KNOWN_TARGETS_MAX = 20;

/**
 * Most items handed to the receiver in one PlayNow message. Each one is only a
 * few ids, but a Cast message is capped at 64 KB, so a long music queue is sent
 * as a window of this size around the selected track.
 */
export const RECEIVER_MAX_QUEUE_ITEMS = 100;

/**
 * How long a cast waits for the receiver to load the item before telling the
 * user it did not start. A receiver that cannot reach the server fails on its
 * first request without a word back, so this wait is the only sign of it. A
 * receiver fetches the item and runs PlaybackInfo before loading, which takes
 * a few seconds on a home network.
 */
export const RECEIVER_LOAD_TIMEOUT_MS = 30_000;

/**
 * How long a cast waits for the receiver to take a PlayNow sent before it, before it sends its own. The receiver runs
 * each PlayNow on its own, item read then PlaybackInfo, and loads the one whose reads end last: sent too close, the
 * older can replace the newer (a Change's film over a Play pressed as the next TV connects). Its first status, within
 * a few seconds on a home network, says it took it; past this wait it counts as lost and the newer goes anyway.
 */
export const RECEIVER_EARLIER_PLAY_WAIT_MS = 10_000;

/**
 * How long after an add to the TV's queue went again the first one may still come, once the TV changed track. Both
 * read the same to the phone: past this wait, the same tracks at the end of the queue are another phone's add.
 */
export const RECEIVER_LATE_ADD_WAIT_MS = 10_000;

/**
 * How long a receiver that finished an item, or reloads its stream, may stay
 * idle before it counts as stopped. It runs GET /Items and PlaybackInfo before
 * the next item buffers; until then the queue goes on, and a Play, Next or
 * Previous would race its own move. CastEngineConstants.kt and
 * CastEngineConstants.swift hold the same wait.
 */
export const RECEIVER_NEXT_ITEM_WAIT_MS = 15_000;

/**
 * How long a status asked of the receiver is waited for before the one held
 * stands in. The receiver reports on events only, so "Continue here" asks it
 * where it is; it answers in well under a second on a home network.
 */
export const RECEIVER_STATUS_TIMEOUT_MS = 2_000;

/**
 * How long the server is waited for to describe what a TV plays, or its
 * series. The TV plays on meanwhile; past this "Continue here" gives up and
 * says so, and the remote opens with what the TV says itself, instead of
 * holding later taps.
 */
export const RECEIVER_ITEM_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * How long a Play pressed while a receiver connects waits for the connection.
 * Connections took a few seconds on the bench; past this the press gives up and
 * says the connection failed, instead of starting much later on its own.
 */
export const PLAY_TARGET_WAIT_MS = 20_000;

/**
 * How long a send to a TV that just connected waits for its session to start. iOS can tell JS the TV connected before
 * the module holds the session (two SDK listeners, the target's first), a gap of one main thread turn: past this,
 * no session is coming and the send says the connection failed.
 */
export const CAST_CONNECTED_SESSION_WAIT_MS = 2_000;

/**
 * How long the video a "Change" carries waits for the next TV. Longer than the bound the native side gives a
 * connection (CONNECT_TIMEOUT_MS, 30 s, on both): a TV that fails is then given up there first, and the app goes
 * back to the TV left instead (utils/cast/switchBack).
 */
export const SWITCH_CARRY_WAIT_MS = 40_000;

/**
 * How long after a "Change" connects the next TV the TV left stays the way back, until the next TV plays: lost
 * before that, it failed the Change (utils/cast/switchBack). The bound a cast gives the receiver to load.
 */
export const SWITCH_LOAD_WINDOW_MS = RECEIVER_LOAD_TIMEOUT_MS;

/**
 * Tries at opening the receiver channel before a command gives up. A session
 * that changes again on every try is a device the sender cannot hold on to,
 * and giving up beats looping on it.
 */
export const RECEIVER_CHANNEL_OPEN_ATTEMPTS = 3;

/**
 * How far back, in seconds, the stop reporter looks for the receiver's
 * session: the window jellyfin-web's dashboard lists sessions over. The server
 * stops a playing session that has not checked in for 5 minutes, on a 5 minute
 * timer, so one it still has playing was active well within it.
 */
export const RECEIVER_SESSION_WINDOW_SECONDS = 960;

/**
 * After a Cast session ends on a connection loss, how long to leave the
 * receiver to report its own stop before checking on it.
 */
export const RECEIVER_STOP_GRACE_MS = 3_000;

/**
 * Once the phone closed the receiver app (a stop from the phone, a Change),
 * how long to leave the receiver to report its own stop before looking at the
 * server: on the Chromecast that report came up to 3 s after the phone's look
 * (bench, 15/12), and a look before it stopped the session a second time, at
 * an older position.
 */
export const RECEIVER_CLOSED_STOP_GRACE_MS = 5_000;

/**
 * While the output sheet's Stop waits for the server to have the receiver's
 * stop, how often the phone reads the server: that stop took 2.2 to 3.4 s from
 * the media stop on both TVs, most of it the server ending the transcode
 * (bench, 15/12, read every 200 ms).
 */
export const RECEIVER_STOP_POLL_MS = 200;

/**
 * How long the phone reads the server for that stop at most: past the Cast
 * port's own wait (RECEIVER_STOP_WAIT_MS, 6 s), whose end closes the receiver
 * app and ends this watch with the session.
 */
export const RECEIVER_STOP_WATCH_MS = 8_000;

/**
 * Once the receiver app is closed (a stop from the phone, a Change), when to
 * look at the server once more for that TV: a progress report it sent as it
 * closed can reach the server after the stop and play its session on. The TV
 * closed 2 s after a Change on the bench, and its late report came 0.2 s after
 * the stop.
 */
export const RECEIVER_STOP_RECHECK_MS = 5_000;

/**
 * The latest that check may come, from the stop: Android holds a timer while
 * the app is away or covered, and by the time it fires the TV can play
 * something new.
 */
export const RECEIVER_STOP_RECHECK_LATEST_MS = 15_000;

/**
 * The receiver reports progress every ~5 s while playing, so a session that has
 * not checked in across this window is no longer backed by a running receiver.
 * Three missed reports keeps one late request from reading as a dead TV.
 */
export const RECEIVER_LIVENESS_WINDOW_MS = 15_000;

/**
 * How often the music player moves its position on while the receiver plays a
 * queue. The receiver reports its position only when its state changes, so in
 * between the player counts on from the last report.
 */
export const MUSIC_CAST_PROGRESS_TICK_MS = 1_000;

/**
 * A track the receiver stopped within this much of its end counts as played
 * to the end: play then starts it again from its top, not from its last
 * seconds.
 */
export const MUSIC_CAST_RESUME_END_MARGIN_SECONDS = 2;

/**
 * An error the receiver reports within this long of its first report on a
 * queue sent to start mid track is the receiver failing to start there, as a
 * Google TV Streamer does with FLAC: the queue goes again from the top of that
 * track, once. A later error is the stream failing, which is not retried.
 */
export const MUSIC_CAST_START_FAILURE_WINDOW_MS = 10_000;

/**
 * Where the native output sheet puts a receiver's name in a text JS sends it
 * (OutputPickerStrings.kt and OutputPickerStrings.swift replace this same marker).
 */
export const OUTPUT_PICKER_NAME_MARKER = "{{name}}";
