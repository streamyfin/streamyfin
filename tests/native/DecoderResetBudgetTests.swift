@main
enum DecoderResetBudgetTests {
    static func main() {
        let settled = DecoderResetBudget.settledDecoding

        // A stream VideoToolbox cannot show (#1923) fails again right after each reset.
        var budget = DecoderResetBudget()
        precondition(budget.take(at: 0)?.isLast == false, "The first reset hands the stream back to VideoToolbox")
        budget.observeDecoder(hardware: true, at: 0.5)
        precondition(budget.take(at: 2)?.isLast == false,
                     "A failure soon after VideoToolbox restarts belongs to the same run")
        budget.observeDecoder(hardware: true, at: 2.5)
        precondition(budget.take(at: 4)?.isLast == true,
                     "The third reset of a run leaves the stream on software decoding")
        precondition(budget.take(at: 6) == nil && budget.take(at: 4_000) == nil,
                     "A spent run refuses every later failure of the file")

        // Each screen lock in PiP fails the layer once. With VideoToolbox decoding
        // between locks, the third lock of a film used to leave it on software.
        budget = DecoderResetBudget()
        precondition(budget.take(at: 0)?.attempt == 1, "The first reset of a file starts a run")
        for lock in 1...4 {
            let at = Double(lock) * 40
            budget.observeDecoder(hardware: true, at: at - 39)
            budget.observeDecoder(hardware: false, at: at - 9)
            budget.observeDecoder(hardware: true, at: at - 8)
            precondition(budget.take(at: at)?.attempt == 1,
                         "VideoToolbox decoding for a while after a reset ends the run")
        }

        budget = DecoderResetBudget()
        _ = budget.take(at: 0)
        budget.observeDecoder(hardware: true, at: 1)
        precondition(budget.take(at: 1 + settled)?.attempt == 1,
                     "A run also ends when VideoToolbox is still decoding at the next failure")
        budget.observeDecoder(hardware: true, at: 20)
        precondition(budget.take(at: 20 + settled - 1)?.attempt == 2,
                     "A shorter stretch of VideoToolbox does not end the run")

        // Paused time proves nothing about the decoder: only the time it ran counts.
        budget = DecoderResetBudget()
        _ = budget.take(at: 0)
        budget.observeDecoder(hardware: true, at: 1)
        budget.playbackPauseChanged(true, at: 2)
        budget.playbackPauseChanged(false, at: 20)
        precondition(budget.take(at: 21)?.attempt == 2,
                     "A long pause between two failures does not end the run")
        // A file that loads paused reports its pause state before its first sample.
        budget = DecoderResetBudget()
        _ = budget.take(at: 0)
        budget.playbackPauseChanged(true, at: 1)
        budget.observeDecoder(hardware: true, at: 2)
        precondition(budget.take(at: 15)?.attempt == 2,
                     "Hardware decoding that has only sat paused does not end the run")

        budget = DecoderResetBudget()
        _ = budget.take(at: 0)
        budget.observeDecoder(hardware: true, at: 1)
        budget.playbackPauseChanged(true, at: 2)
        budget.playbackPauseChanged(false, at: 20)
        _ = budget.take(at: 21)
        budget.observeDecoder(hardware: true, at: 22)
        budget.playbackPauseChanged(true, at: 25)
        budget.playbackPauseChanged(false, at: 60)
        precondition(budget.take(at: 60 + settled - 3)?.attempt == 1,
                     "Time playing on either side of a pause adds up to a settled run")

        budget = DecoderResetBudget()
        budget.observeDecoder(hardware: true, at: 0)
        _ = budget.take(at: 100)
        precondition(budget.take(at: 102)?.attempt == 2,
                     "VideoToolbox decoding before a reset does not end the run it starts")
        budget.observeDecoder(hardware: false, at: 103)
        precondition(budget.take(at: 200)?.attempt == 3,
                     "Time on software decoding does not end a run")

        // A stream that keeps failing after long healthy stretches is not retried forever.
        budget = DecoderResetBudget()
        for reset in 0..<DecoderResetBudget.resetsPerFile {
            let at = Double(reset) * 60
            budget.observeDecoder(hardware: true, at: at - 50)
            let taken = budget.take(at: at)
            precondition(taken?.attempt == 1 && taken?.isLast == (reset == DecoderResetBudget.resetsPerFile - 1),
                         "Every file gets a bounded number of resets, the last one on software")
        }
        budget.observeDecoder(hardware: true, at: 10_000)
        precondition(budget.take(at: 10_100) == nil, "No reset past the file's budget")
        budget.startNewRun()
        precondition(budget.take(at: 10_200) == nil, "A new run does not reopen a spent file")

        // iOS fails the layer while decoding is not allowed: a run spent while the
        // phone was locked says nothing about the stream.
        budget = DecoderResetBudget()
        for at in [0.0, 1, 2] { _ = budget.take(at: at) }
        precondition(budget.take(at: 3) == nil, "The run is spent")
        budget.startNewRun()
        let afterForeground = budget.take(at: 4)
        precondition(afterForeground?.attempt == 1 && afterForeground?.isLast == false,
                     "Back in the foreground, the next failure starts a new run")

        print("DecoderResetBudgetTests passed")
    }
}
