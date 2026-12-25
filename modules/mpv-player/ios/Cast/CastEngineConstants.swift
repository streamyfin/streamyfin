import Foundation

/// Timings and sizes of the native Cast engine. constants/Cast.test.ts keeps the shared ones in
/// step with constants/Cast.ts.
enum CastEngineConstants {
  /// Same value as RECEIVER_LOAD_TIMEOUT_MS: the wait the JS sender gives a load before saying it did not start.
  static let loadTimeoutMs: Double = 30_000
  /// The chrome draws its progress from one position a second; the engine's own timer ticks at this pace.
  static let progressIntervalMs: Double = 1_000
  /// The receiver runs GET /Items and PlaybackInfo before the next item buffers; silence past this is an end.
  static let nextItemWaitMs: Double = 15_000
  /// A stop no send of ours explains waits this long for another item before it counts as one: another sender's Next
  /// or Play stops the item the receiver plays before it loads the next (1.6 s on the bench, 14/12). Twin: STOP_HOLD_MS.
  static let stopHoldMs: Double = 5_000
  /// Same value as RECEIVER_MAX_QUEUE_ITEMS: a Cast message is capped at 64 KB, so PlayLast pages a long queue.
  static let maxQueueItems = 100
  /// iOS only: a status without media while our item buffers is a stop from the TV (the bench, 25/11) or a stream the
  /// receiver starts again (a transcode restarting). The stop is said once this long passes with no media back.
  static let stopConfirmMs: Double = 4_000
  /// How long, while the TV plays, a subtitle asked for outlasts its reports that name another: one sent before the TV
  /// took it is past by then, the receiver reporting at least every 1.5 s while it plays. Twin: SUBTITLE_REPORT_WAIT_MS.
  static let subtitleReportWaitMs: Double = 5_000
}
