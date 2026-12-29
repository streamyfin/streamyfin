import Foundation

// Standalone check for PiPClock, run by scripts/ios/test-pip-clock.sh.
@main
enum PiPClockTests {
    static func main() {
        // The range start puts mpv's position 0 on the timebase, so progress (now - start) is the position.
        precondition(PiPClock.rangeStart(now: 100_012.5, position: 12.5) == 100_000, "start is now minus position")
        precondition(PiPClock.rangeStart(now: 100_000, position: 0) == 100_000, "start at position 0")

        // The initial time leaves the start positive for any position a video can reach (a 24 h file).
        precondition(PiPClock.rangeStart(now: PiPClock.initialTime, position: 86_400) > 0, "start stays positive")

        // While playing, the timebase and the position advance together: no new range.
        let start = PiPClock.rangeStart(now: 100_010, position: 10)
        precondition(!PiPClock.needsNewRange(now: 100_020, rangeStart: start, position: 20), "in step, no resend")
        precondition(!PiPClock.needsNewRange(now: 100_020, rangeStart: start, position: 20.2), "0.2 s drift, no resend")
        precondition(!PiPClock.needsNewRange(now: 100_020, rangeStart: start, position: 19.75), "exactly the threshold, no resend")

        // A seek, a stall (mpv stops, the clock does not) or a speed change opens a gap.
        precondition(PiPClock.needsNewRange(now: 100_020, rangeStart: start, position: 60), "seek forward resends")
        precondition(PiPClock.needsNewRange(now: 100_020, rangeStart: start, position: 5), "seek back resends")
        precondition(PiPClock.needsNewRange(now: 100_020.6, rangeStart: start, position: 20), "stall of 0.6 s resends")
        precondition(PiPClock.needsNewRange(now: 100_020, rangeStart: start, position: 20.3), "0.3 s ahead resends")

        print("PiPClock checks passed")
    }
}
