import Foundation

/// Bounds the decoder resets that follow display layer failures in one file.
///
/// Resets come in runs. A stream VideoToolbox cannot show fails again right
/// after each reset, so its run is spent after `resetsPerRun` resets and the
/// file stays on software decoding. A run ends once VideoToolbox has decoded
/// for `settledDecoding` since the last reset: iOS ends the decoder at each
/// screen lock in PiP, and those failures, each after a stretch of working
/// hardware decoding, must not add up over a film. `resetsPerFile` stays as a
/// backstop for a stream that keeps failing after long healthy stretches.
///
/// Only iOS reports the decoder in use (`observeDecoder`), so on tvOS no run
/// ends early and the budget is the plain per-file count it always was.
struct DecoderResetBudget {
    struct Reset {
        let attempt: Int
        /// The last reset leaves mpv on software decoding.
        let isLast: Bool
    }

    static let resetsPerRun = 3
    static let resetsPerFile = 20
    /// Hardware decoding time after a reset that ends its run. A failing
    /// VideoToolbox restart breaks within a couple of seconds.
    static let settledDecoding: TimeInterval = 10

    private var runResets = 0
    private var fileResets = 0
    /// Hardware decoding time banked by stretches that a pause cut short.
    private var hardwareTime: TimeInterval = 0
    /// Start of the stretch of hardware decoding that is running now. Nil while
    /// paused: a decoder that sits idle for a minute has not proven it works.
    private var hardwareSince: TimeInterval?
    private var onHardware = false
    private var paused = false
    private var settled = false

    /// Called with each sample of the decoder in use.
    mutating func observeDecoder(hardware: Bool, at now: TimeInterval) {
        if hardware {
            if !onHardware, !paused { hardwareSince = now }
            onHardware = true
        } else {
            settle(at: now)
            onHardware = false
            hardwareSince = nil
            hardwareTime = 0
        }
    }

    /// Paused time does not count towards `settledDecoding`.
    mutating func playbackPauseChanged(_ paused: Bool, at now: TimeInterval) {
        guard paused != self.paused else { return }
        self.paused = paused
        if paused {
            if let hardwareSince { hardwareTime += now - hardwareSince }
            hardwareSince = nil
        } else if onHardware {
            hardwareSince = now
        }
    }

    /// Ends the run, spent or not. Called when the app comes back to the
    /// foreground: iOS fails the layer while decoding is not allowed (a locked
    /// phone with the video on an external display), so those failures say
    /// nothing about the stream. `resetsPerFile` keeps counting.
    mutating func startNewRun() {
        runResets = 0
    }

    /// Spends one reset, or returns nil once the run or the file is spent.
    mutating func take(at now: TimeInterval) -> Reset? {
        guard runResets < Self.resetsPerRun, fileResets < Self.resetsPerFile else { return nil }
        settle(at: now)
        if settled { runResets = 0 }
        runResets += 1
        fileResets += 1
        hardwareSince = nil
        hardwareTime = 0
        onHardware = false
        settled = false
        return Reset(
            attempt: runResets,
            isLast: runResets == Self.resetsPerRun || fileResets == Self.resetsPerFile
        )
    }

    private mutating func settle(at now: TimeInterval) {
        let running = hardwareSince.map { now - $0 } ?? 0
        if hardwareTime + running >= Self.settledDecoding {
            settled = true
        }
    }
}
