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
    private var hardwareSince: TimeInterval?
    private var settled = false

    /// Called with each sample of the decoder in use.
    mutating func observeDecoder(hardware: Bool, at now: TimeInterval) {
        if hardware {
            if hardwareSince == nil { hardwareSince = now }
        } else {
            settle(at: now)
            hardwareSince = nil
        }
    }

    /// Spends one reset, or returns nil once the run or the file is spent.
    mutating func take(at now: TimeInterval) -> Reset? {
        guard runResets < Self.resetsPerRun, fileResets < Self.resetsPerFile else { return nil }
        settle(at: now)
        if settled { runResets = 0 }
        runResets += 1
        fileResets += 1
        hardwareSince = nil
        settled = false
        return Reset(
            attempt: runResets,
            isLast: runResets == Self.resetsPerRun || fileResets == Self.resetsPerFile
        )
    }

    private mutating func settle(at now: TimeInterval) {
        if let hardwareSince, now - hardwareSince >= Self.settledDecoding {
            settled = true
        }
    }
}
