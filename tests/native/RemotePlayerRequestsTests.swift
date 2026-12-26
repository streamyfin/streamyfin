import Foundation

// The local player's Remote asks JS for the remote player once the local player is gone; a request made while
// no module listens (a JS reload) waits for the next mount, and the event and the mount take it once.
@main
enum RemotePlayerRequestsTests {
    static func main() {
        let requests = RemotePlayerRequests()
        var heard = 0
        let stop = requests.listen { heard += 1 }

        requests.request()
        precondition(heard == 1)
        precondition(requests.consume() != nil)
        precondition(requests.consume() == nil)

        stop()
        requests.request()
        precondition(heard == 1)
        precondition(requests.consume() != nil)

        print("PASS: a remote player request is heard, kept while no one listens, and taken once")

        // Taken, it says how old it is (lot 5 review, M8): JS counts its wait from the request, so a JS instance
        // started much later opens nothing by itself.
        var now: TimeInterval = 1
        let timed = RemotePlayerRequests(clock: { now })
        timed.request()
        now += 45
        precondition(timed.consume() == 45_000)
        precondition(timed.consume() == nil)

        print("PASS: a kept remote player request says how old it is")
    }
}
