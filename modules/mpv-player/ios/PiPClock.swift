import Foundation

/// The picture in picture window's clock. The display layer's control timebase runs on the
/// host clock at rate 1 from creation and is never written: mpv stamps every frame it
/// enqueues with the timebase's current time, so writing it backwards makes the queued
/// frames wait. Playback progress is a mapping instead: the time range handed to AVKit
/// starts where mpv's position 0 sits on the timebase.
enum PiPClock {
    /// The timebase's start. Far from 0 so the range start (now - position) stays positive.
    static let initialTime: Double = 100_000

    /// How far the window's progress may drift from mpv's position, in seconds, before the
    /// time range is sent again.
    static let driftThreshold: Double = 0.25

    /// Where mpv's position 0 sits on the timebase.
    static func rangeStart(now: Double, position: Double) -> Double {
        now - position
    }

    /// The window's progress, `now - rangeStart`, is off mpv's position by more than the
    /// threshold. Only meaningful while the window plays: a paused one holds its time.
    static func needsNewRange(now: Double, rangeStart: Double, position: Double) -> Bool {
        abs((now - rangeStart) - position) > driftThreshold
    }
}
