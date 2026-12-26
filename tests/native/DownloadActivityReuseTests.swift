import Foundation

@main
enum DownloadActivityReuseTests {
    static func main() {
        let running = DownloadActivityReuse.Candidate(id: "running", isLive: true)
        let ended = DownloadActivityReuse.Candidate(id: "ended", isLive: false)
        let ending = DownloadActivityReuse.Candidate(id: "ending", isLive: true)

        func pick(
            _ candidates: [DownloadActivityReuse.Candidate], current: String? = nil,
            ending: Set<String> = []
        ) -> String? {
            DownloadActivityReuse.pick(from: candidates, current: current, ending: ending)
        }

        precondition(pick([]) == nil, "nothing to reuse")
        precondition(pick([running]) == "running", "one left by an earlier process is reused")
        precondition(
            pick([ended]) == nil,
            "one that ended stays on the Lock Screen for a while and shows nothing new")
        precondition(
            pick([ending], ending: ["ending"]) == nil,
            "one that was asked to end is still live for a moment")
        precondition(pick([ended, running]) == "running", "an ended one does not hide a live one")

        let other = DownloadActivityReuse.Candidate(id: "other", isLive: true)
        precondition(pick([other, running], current: "running") == "running", "ours comes first")
        precondition(
            pick([other], current: "dismissed") == "other", "ours is gone, another one is there")
        precondition(
            pick([ended, other], current: "ended") == "other", "ours ended, another one is there")

        print("DownloadActivityReuse: all checks passed")
    }
}
