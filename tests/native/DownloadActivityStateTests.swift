import Foundation

@main
enum DownloadActivityStateTests {
    static func main() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        let end = start.addingTimeInterval(60)
        let waiting: [DownloadActivityState] = [.queued, .waitingServer, .noSpace, .stalled]
        let still = waiting + [.completed, .failed]

        // iOS moves such a bar by itself, up to the end, with nothing coming in.
        precondition(DownloadActivityState.downloading.movingBar(from: start, to: end, isStale: false) == start...end)
        for state in still {
            precondition(state.movingBar(from: start, to: end, isStale: false) == nil, "\(state) moves by itself")
        }
        // No speed yet, or none that makes sense.
        precondition(DownloadActivityState.downloading.movingBar(from: nil, to: end, isStale: false) == nil)
        precondition(DownloadActivityState.downloading.movingBar(from: start, to: nil, isStale: false) == nil)
        precondition(DownloadActivityState.downloading.movingBar(from: end, to: start, isStale: false) == nil)

        // The app is suspended and the end it promised has passed: a full bar would be a lie.
        precondition(
            DownloadActivityState.downloading.movingBar(from: start, to: end, isStale: true) == nil)

        // Bytes can come in again with the app suspended, and nothing says so. The other waits end
        // with the app.
        precondition(
            (still + [.downloading]).filter(\.getsOld) == [.stalled, .downloading],
            "only what iOS changes without the app gets old")

        // The bar stops where the download really is.
        for state in waiting + [.downloading, .failed] {
            precondition(state.barProgress(0.42) == 0.42, "\(state)")
        }
        precondition(DownloadActivityState.completed.barProgress(0.42) == 1)
        precondition(DownloadActivityState.downloading.barProgress(1.3) == 1)
        precondition(DownloadActivityState.queued.barProgress(-1) == 0)

        precondition(waiting.allSatisfy(\.isWaiting))
        precondition(
            [DownloadActivityState.downloading, .completed, .failed].allSatisfy { !$0.isWaiting })

        let labels = [
            "downloading": "D", "completed": "C", "failed": "F", "queued": "Q",
            "waiting_server": "S", "no_space": "N", "stalled": "W",
        ]
        let said = (still + [.downloading]).map { $0.label(in: labels) }
        precondition(said == ["Q", "S", "N", "W", "C", "F", "D"])
        // An activity keeps the labels it was opened with, by an earlier version of the app too.
        let former = labels.filter { !["waiting_server", "no_space", "stalled"].contains($0.key) }
        precondition(waiting.map { $0.label(in: former) } == ["Q", "Q", "Q", "Q"])
        precondition(DownloadActivityState.noSpace.label(in: [:]) == "")

        print("DownloadActivityState: all checks passed")
    }
}
