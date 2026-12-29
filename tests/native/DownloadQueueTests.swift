import Foundation

@main
enum DownloadQueueTests {
    static let start = Date(timeIntervalSince1970: 1_000_000)
    static let gigabyte: Int64 = 1_000_000_000
    static let options = DownloadOptions(
        transcoded: false, allowMetered: true, retryLimit: 5,
        retryDelays: [1, 2, 4, 8, 15], retryInterval: 60)
    static let conversion = DownloadOptions(
        transcoded: true, allowMetered: true, retryLimit: 1,
        retryDelays: [1, 2, 4, 8, 15], retryInterval: 60)

    static func title(
        _ name: String, options: DownloadOptions? = options, needsAppHeaders: Bool = false,
        headers: [String: String]? = nil, estimated: Int64 = 0, stallAfter: TimeInterval? = 15
    ) -> DownloadEntry {
        DownloadEntry(
            url: "https://a.example/\(name)", destinationPath: "/d/\(name)",
            metadata: DownloadActivityMetadata(
                itemId: name, title: name, subtitle: "", posterFileName: nil,
                estimatedTotalBytes: estimated, labels: [:], stallAfter: stallAfter),
            options: options, needsAppHeaders: needsAppHeaders, headers: headers, createdAt: start)
    }

    /// The name of what starts next, with the seconds it has to wait.
    static func next(_ queue: DownloadQueue, at now: Date = start, free: Int64 = 0) -> String? {
        queue.nextStart(now: now, freeSpace: free).map { next in
            let name = queue[next.id]!.metadata!.itemId
            return next.notBefore.map { "\(name)+\(Int($0.timeIntervalSince(now)))" } ?? name
        }
    }

    @discardableResult
    static func begin(_ queue: inout DownloadQueue, at now: Date = start, free: Int64 = 0) -> UUID {
        let next = queue.nextStart(now: now, freeSpace: free)!
        queue.begin(next.id, attempt: UUID().uuidString, notBefore: next.notBefore)
        return next.id
    }

    static func filled(_ titles: DownloadEntry...) -> DownloadQueue {
        var queue = DownloadQueue()
        titles.forEach { try! queue.enqueue($0) }
        return queue
    }

    static func state(_ queue: DownloadQueue, _ id: UUID) -> DownloadEntry.State? { queue[id]?.state }

    static func main() throws {
        order()
        refresh()
        sharedDestination()
        newAddressWhileWaiting()
        events()
        retries()
        turns()
        space()
        spaceThatNeverComes()
        interruptions()
        proxyHeaders()
        withoutOptions()
        interruptedAgainAndAgain()
        pauses()
        pausesByFile()
        lockScreen()
        lockScreenOfAWaitingQueue()
        lockScreenAtTheEnd()
        lockScreenWithTwoTransfers()
        lockScreenWithMusic()
        lockScreenLeftWithMusic()
        lockScreenDuringAWait()
        lockScreenOfAQuietTransfer()
        try storage()
        print("DownloadQueue checks passed")
    }

    static func order() {
        // One at a time, in the order they came.
        var queue = filled(title("a"), title("b"))
        precondition(next(queue) == "a")
        let a = begin(&queue)
        precondition(state(queue, a) == .running && queue[a]!.taskId == 1)
        precondition(next(queue) == nil && queue.queuedCount == 1 && !queue.isIdle)
        queue.remove(a)
        precondition(next(queue) == "b")
        let b = begin(&queue)
        // The number JS knows a download by is never given twice.
        precondition(queue[b]!.taskId == 2)
        queue.remove(b)
        precondition(queue.isIdle && queue.entries.isEmpty)
    }

    static func refresh() {
        // Already waiting: same place, new address and headers.
        var queue = filled(title("a"), title("b"), title("c"))
        begin(&queue)
        var again = title("b", needsAppHeaders: true, headers: ["X": "1"])
        again.url = "https://a.example/b?new"
        let b = try! queue.enqueue(again)
        precondition(queue.entries.map { $0.metadata!.itemId } == ["a", "b", "c"])
        precondition(queue[b]!.url == "https://a.example/b?new" && queue[b]!.headers == ["X": "1"])
        precondition(queue[b]!.needsAppHeaders)
        // Running: left alone.
        var running = title("a")
        running.url = "https://a.example/a?new"
        let a = try! queue.enqueue(running)
        precondition(queue[a]!.url == "https://a.example/a" && state(queue, a) == .running)
        // Without a destination, the address tells one from another.
        var loose = title("x")
        loose.destinationPath = nil
        var other = title("y")
        other.destinationPath = nil
        precondition(try! queue.enqueue(loose) == queue.enqueue(loose))
        precondition(try! queue.enqueue(loose) != queue.enqueue(other))
    }

    static func sharedDestination() {
        // Two items with one file name: the second is refused, and changes nothing.
        var queue = filled(title("a"), title("gone"))
        let gone = queue.entries[1].id
        queue.begin(gone, attempt: "gone", notBefore: nil)
        _ = queue.fail(gone, .http(404), keptBytes: 0, now: start)
        var other = title("b")
        other.destinationPath = "/d/a"
        do {
            try queue.enqueue(other)
            preconditionFailure("two items share a file")
        } catch {
            precondition(error.localizedDescription == "Another download is already using this file")
        }
        precondition(queue.entries.count == 1 && queue.entries[0].url == "https://a.example/a")
        precondition(queue.takeFailed().count == 1)
        // A side that does not say which item it is about is believed.
        other.metadata = nil
        precondition(try! queue.enqueue(other) == queue.entries[0].id)
        precondition(try! queue.enqueue(title("a")) == queue.entries[0].id)
    }

    static func newAddressWhileWaiting() {
        /// A title whose next try is already with the system, resuming from what it kept.
        func waiting(_ headers: [String: String]? = nil) -> (DownloadQueue, UUID) {
            var queue = filled(title("a", needsAppHeaders: headers != nil, headers: headers))
            _ = queue.fail(begin(&queue), .unreachable, keptBytes: 700, now: start)
            let id = begin(&queue)
            precondition(state(queue, id) == .waiting && queue[id]!.hasTransfer)
            return (queue, id)
        }

        var (queue, a) = waiting()
        let attempt = queue[a]!.attempt
        try! queue.enqueue(title("a"))
        precondition(queue[a]!.attempt == attempt && state(queue, a) == .waiting, "nothing changed")
        // `Authorization` is written by the app and by the module, each its own way.
        try! queue.enqueue(title("a", headers: ["Authorization": "Full"]))
        precondition(queue[a]!.attempt == attempt)

        var renamed = title("a")
        renamed.url = "https://b.example/a"
        renamed.keptBytes = 700
        var wifiOnly = title("a")
        wifiOnly.options!.allowMetered = false
        for change in [renamed, wifiOnly, title("a", needsAppHeaders: true, headers: ["X": "1"])] {
            (queue, a) = waiting()
            let attempt = queue[a]!.attempt!
            try! queue.enqueue(change)
            precondition(queue.id(attempt: attempt, sessionTaskId: 0) == nil, "the old transfer is heard")
            precondition(state(queue, a) == .queued && next(queue) == "a" && queue[a]!.taskId == 1)
            precondition(queue[a]!.keptBytes == 0 && queue[a]!.url == change.url)
            precondition(queue[a]!.headers == change.headers)
            precondition(queue[a]!.options == change.options)
        }

        // Headers the relaunch lost are taken for the same, and serve for the tries after this one.
        let proxy = ["X": "1"]
        (queue, a) = waiting(proxy)
        queue = try! JSONDecoder().decode(DownloadQueue.self, from: JSONEncoder().encode(queue))
        let kept = queue[a]!.attempt
        try! queue.enqueue(title("a", needsAppHeaders: true, headers: proxy))
        precondition(queue[a]!.attempt == kept && queue[a]!.headers == proxy)
        try! queue.enqueue(title("a", needsAppHeaders: true, headers: ["x": "1"]))
        precondition(queue[a]!.attempt == kept, "a header name has no case")
        try! queue.enqueue(title("a", needsAppHeaders: true, headers: ["X": "2"]))
        precondition(queue[a]!.attempt == nil)
        // The user removed them.
        (queue, a) = waiting(proxy)
        queue = try! JSONDecoder().decode(DownloadQueue.self, from: JSONEncoder().encode(queue))
        try! queue.enqueue(title("a"))
        precondition(queue[a]!.attempt == nil && !queue[a]!.needsAppHeaders)
    }

    static func events() {
        // Only the current attempt is heard.
        var queue = filled(title("a"))
        let a = queue.entries[0].id
        queue.begin(a, attempt: "first", notBefore: nil)
        precondition(queue.id(attempt: "first", sessionTaskId: 9) == a)
        _ = queue.fail(a, .cut, keptBytes: 0, now: start)
        precondition(queue.id(attempt: "first", sessionTaskId: 9) == nil)
        queue.begin(a, attempt: "second", notBefore: nil)
        precondition(queue.id(attempt: "first", sessionTaskId: 9) == nil)
        precondition(queue.id(attempt: "second", sessionTaskId: 9) == a)
        // A bare number is only believed for a transfer older than the attempts.
        precondition(queue.id(attempt: nil, sessionTaskId: 1) == nil)
        queue.adopt(url: "u", destinationPath: "/d/old", metadata: nil, createdAt: start, sessionTaskId: 7)
        let old = queue.id(attempt: nil, sessionTaskId: 7)!
        precondition(state(queue, old) == .running && queue[old]!.taskId == 7)
        precondition(queue.id(attempt: "7", sessionTaskId: 7) == nil)
        // And the next number starts past it.
        let b = try! queue.enqueue(title("b"))
        queue.begin(b, attempt: "b", notBefore: nil)
        precondition(queue[b]!.taskId == 8)
    }

    static func retries() {
        // The server is out of reach: again after 1, 2, 4, 8, 15 s, then every minute, for good.
        var queue = filled(title("a"))
        var now = start
        for (index, delay) in [1, 2, 4, 8, 15, 60, 60, 60].enumerated() {
            let failure: TransferFailure = index % 2 == 0 ? .unreachable : .http(503)
            let a = begin(&queue, at: now)
            guard case .retrying(let entry) = queue.fail(a, failure, keptBytes: 0, now: now) else {
                preconditionFailure("try \(index) gave up")
            }
            precondition(entry.state == .waiting && entry.taskId == 1)
            precondition(entry.retryAt == now.addingTimeInterval(TimeInterval(delay)), "try \(index)")
            precondition(next(queue, at: now) == "a+\(delay)", "try \(index)")
            // Handed to the system with its delay, it waits; the first byte makes it run.
            let id = begin(&queue, at: now)
            precondition(state(queue, id) == .waiting)
            precondition(queue.progressed(id, received: 1, expected: 10, now: start) == true)
            precondition(queue.progressed(id, received: 2, expected: 10, now: start) == false)
            precondition(state(queue, id) == .running && queue[id]!.retryAt == nil)
            _ = queue.interrupt(id, keptBytes: 0, now: start)
            now += 1000
        }

        // The server was there: five new tries for an original, one for a conversion.
        for (options, limit) in [(options, 5), (conversion, 1)] {
            var queue = filled(title("a", options: options))
            for failure in Array(repeating: TransferFailure.cut, count: limit) {
                let a = begin(&queue)
                guard case .retrying = queue.fail(a, failure, keptBytes: 0, now: start) else {
                    preconditionFailure("\(limit): gave up early")
                }
            }
            let a = begin(&queue)
            guard case .failed(let entry) = queue.fail(a, .http(500), keptBytes: 0, now: start) else {
                preconditionFailure("\(limit): never gave up")
            }
            precondition(entry.metadata!.itemId == "a" && queue.entries.isEmpty)
            precondition(queue.takeFailed().count == 1)
        }

        // Going further than ever clears the count. A conversion has nothing to go further from.
        for (options, survives) in [(options, true), (conversion, false)] {
            var queue = filled(title("a", options: options))
            var retrying = true
            for bytes in 1...8 where retrying {
                let a = begin(&queue)
                let outcome = queue.fail(a, .cut, keptBytes: Int64(bytes) * 1000, now: start)
                if case .retrying(let entry) = outcome {
                    precondition(entry.keptBytes == (options.transcoded ? 0 : Int64(bytes) * 1000))
                    precondition(entry.retryAt == start.addingTimeInterval(1))
                } else {
                    retrying = false
                }
            }
            precondition(retrying == survives)
        }

        // What JS kept is where it starts from, not new ground.
        var kept = title("a")
        kept.keptBytes = 5000
        kept.reachedBytes = 5000
        queue = filled(kept)
        for _ in 1...5 { _ = queue.fail(begin(&queue), .cut, keptBytes: 5000, now: start) }
        guard case .failed(let entry) = queue.fail(begin(&queue), .cut, keptBytes: 5000, now: start) else {
            preconditionFailure("no progress, and it never gave up")
        }
        precondition(entry.keptBytes == 5000 && queue.takeFailed()[0].keptBytes == 5000)

        // An answer in error on a resume costs the bytes kept: iOS gives nothing back.
        queue = filled(kept)
        guard case .retrying(let refused) = queue.fail(
            begin(&queue), .http(502), keptBytes: 5000, now: start)
        else { preconditionFailure("502 gave up") }
        precondition(refused.keptBytes == 0)

        // A web page instead of the file: gone once the user signed in to the network, so it gets
        // the usual tries, then it shows.
        for status in [200, 206] {
            queue = filled(kept)
            for _ in 1...5 {
                guard case .retrying(let entry) = queue.fail(
                    begin(&queue), .http(status), keptBytes: 0, now: start), entry.retryAt != nil
                else { preconditionFailure("\(status) gave up early") }
                precondition(entry.keptBytes == 0)
            }
            guard case .failed = queue.fail(begin(&queue), .http(status), keptBytes: 0, now: start)
            else { preconditionFailure("\(status) never gave up") }
        }

        // What only the app can mend, or nobody.
        for failure in [TransferFailure.http(401), .http(403), .http(404), .http(400), .other] {
            queue = filled(title("a"))
            guard case .failed = queue.fail(begin(&queue), failure, keptBytes: 0, now: start) else {
                preconditionFailure("\(failure) was tried again")
            }
        }
        for status in [408, 425, 429, 421, 444, 502, 504, 520, 526, 530] {
            queue = filled(title("a", options: conversion))
            for _ in 1...3 {
                guard case .retrying = queue.fail(begin(&queue), .http(status), keptBytes: 0, now: start)
                else { preconditionFailure("\(status) gave up") }
            }
        }

        // A shorter file on the server: from the start, at once, and only once.
        queue = filled(kept)
        guard case .retrying(let restarted) = queue.fail(
            begin(&queue), .http(416), keptBytes: 0, now: start)
        else { preconditionFailure("416 gave up") }
        precondition(restarted.keptBytes == 0 && restarted.retryAt == nil && next(queue) == "a")
        guard case .failed = queue.fail(begin(&queue), .http(416), keptBytes: 0, now: start) else {
            preconditionFailure("416 twice")
        }
    }

    static func turns() {
        // Between two quick tries a title keeps its turn, then it goes behind the others.
        var queue = filled(title("a"), title("b"))
        for _ in 1...5 {
            _ = queue.fail(begin(&queue), .unreachable, keptBytes: 0, now: start)
            precondition(next(queue)!.hasPrefix("a+"))
        }
        let a = begin(&queue)
        precondition(next(queue) == nil, "its try is with the system, and it still has its turn")
        _ = queue.fail(a, .unreachable, keptBytes: 0, now: start)
        precondition(next(queue) == "b")
        let b = begin(&queue)
        precondition(next(queue) == nil)
        queue.remove(b)
        precondition(next(queue) == "a+60")
        // Once handed over like that it holds nobody back.
        begin(&queue)
        try! queue.enqueue(title("c"))
        precondition(next(queue) == "c")

        // The longest wait first among the late ones.
        queue = filled(title("a"), title("b"))
        for name in ["b", "a"] {
            let id = queue.entries.first { $0.metadata!.itemId == name }!.id
            for _ in 1...6 {
                queue.begin(id, attempt: UUID().uuidString, notBefore: nil)
                _ = queue.fail(id, .unreachable, keptBytes: 0, now: start.addingTimeInterval(name == "a" ? 5 : 0))
            }
        }
        precondition(next(queue, at: start) == "b+60")
        // The clock went back since: do not wait for a date years away.
        precondition(next(queue, at: start.addingTimeInterval(-100_000)) == "b")
    }

    static func space() {
        // No room: it keeps its turn and starts when there is enough for the rest of it.
        var queue = filled(title("a", estimated: 3 * gigabyte), title("b"))
        var a = begin(&queue)
        _ = queue.progressed(a, received: gigabyte, expected: 4 * gigabyte, now: start)
        guard case .retrying(let entry) = queue.fail(a, .noSpace, keptBytes: gigabyte, now: start) else {
            preconditionFailure("a full disk is not final")
        }
        precondition(entry.state == .waiting && entry.keptBytes == gigabyte)
        let later = start + options.retryInterval
        precondition(next(queue, at: later, free: 3 * gigabyte) == nil)
        precondition(next(queue, at: later, free: 3 * gigabyte + DownloadQueue.spareRoom) == "a")
        precondition(queue.isIdle, "nothing to keep the app awake for")

        // A size that was guessed too low: what was received and did not fit is not enough room.
        queue = filled(title("a", options: conversion, estimated: gigabyte))
        a = begin(&queue)
        _ = queue.progressed(a, received: 2 * gigabyte, expected: -1, now: start)
        _ = queue.fail(a, .noSpace, keptBytes: 0, now: start)
        precondition(next(queue, at: later, free: 2 * gigabyte) == nil)
        precondition(next(queue, at: later, free: 2 * gigabyte + DownloadQueue.spareRoom) == "a")
        // The app asks again: it is tried now.
        try! queue.enqueue(title("a", options: conversion))
        precondition(next(queue, free: 0) == "a")
    }

    static func spaceThatNeverComes() {
        // iOS counts as free what it could purge, and may be wrong: the disk is full again as soon
        // as the title starts. Without a wait it would start over without end.
        var queue = filled(title("a"), title("b"))
        for _ in 1...20 {
            _ = queue.fail(begin(&queue, free: .max), .noSpace, keptBytes: 0, now: start)
            precondition(next(queue, free: .max) == "a+60")
        }
        // Handed over with its wait, it still has its turn.
        begin(&queue, free: .max)
        precondition(next(queue, free: .max) == nil)
    }

    static func interruptions() {
        // Swiped away: the title stays, at its place, and starts again by itself.
        var queue = filled(title("a"), title("b"))
        let a = begin(&queue)
        precondition(queue.interrupt(a, keptBytes: 700, now: start)?.keptBytes == 700)
        precondition(state(queue, a) == .queued && next(queue) == "a")
        precondition(queue[a]!.attempts == 0 && queue.takeFailed().isEmpty)
        let converted = filled(title("c", options: conversion))
        var other = converted
        precondition(other.interrupt(begin(&other), keptBytes: 700, now: start)?.keptBytes == 0)
    }

    static func proxyHeaders() {
        // Its headers went with the process: it lets the others pass until the app gives them back.
        var queue = filled(title("a", needsAppHeaders: true), title("b"))
        precondition(next(queue) == "b" && queue.entries[0].reportedState == "queued")
        precondition(queue.queuedCount == 1, "the Live Activity would wait for a title that cannot start")
        try! queue.enqueue(title("a", needsAppHeaders: true, headers: ["X": "1"]))
        precondition(next(queue) == "a")
        // The same after a failure, whose wait then belongs to nobody.
        let a = begin(&queue)
        queue = try! JSONDecoder().decode(DownloadQueue.self, from: JSONEncoder().encode(queue))
        guard case .retrying(let entry) = queue.fail(a, .unreachable, keptBytes: 0, now: start) else {
            preconditionFailure("gave up")
        }
        precondition(entry.reportedState == "queued" && next(queue) == "b")
        queue.remove(begin(&queue))
        precondition(next(queue) == nil && queue.isIdle)
    }

    static func withoutOptions() {
        // As before: the first failure is final, a swipe forgets it, and nothing is noted.
        var queue = filled(title("a", options: nil), title("b", options: nil))
        guard case .failed(let entry) = queue.fail(begin(&queue), .unreachable, keptBytes: 9, now: start)
        else { preconditionFailure("tried again without being asked") }
        precondition(entry.keptBytes == 0)
        precondition(queue.interrupt(begin(&queue), keptBytes: 9, now: start) == nil)
        precondition(queue.entries.isEmpty && queue.takeFailed().isEmpty)
    }

    static func interruptedAgainAndAgain() {
        // iOS can refuse every transfer of a session: started again at once each time, they would
        // follow one another without end.
        var queue = filled(title("a"))
        let a = begin(&queue)
        precondition(queue.interrupt(a, keptBytes: 0, now: start)?.state == .queued)
        begin(&queue)
        let second = queue.interrupt(a, keptBytes: 0, now: start)!
        precondition(second.state == .waiting && second.retryAt == start + options.retryDelays[0])
        for _ in 1...20 {
            begin(&queue)
            precondition(queue.interrupt(a, keptBytes: 0, now: start)!.retryAt! > start, "given up or at once")
        }
        // Bytes came in: the next one is a swipe like any other.
        begin(&queue)
        _ = queue.progressed(a, received: 10, expected: 100, now: start)
        precondition(queue.interrupt(a, keptBytes: 0, now: start)?.state == .queued)
    }

    static func pauses() {
        // It holds its turn until iOS hands the bytes over, and can still finish meanwhile.
        var queue = filled(title("a"), title("b"))
        let a = begin(&queue)
        precondition(queue.pausing(where: { $0.taskId == 99 }) == nil)
        precondition(queue.pausing(where: { $0.taskId == 1 }) == a)
        precondition(next(queue) == nil && queue[a]!.reportedState == "running")
        precondition(queue.id(attempt: queue[a]!.attempt, sessionTaskId: 0) == a)
        // The app was swiped away in between: the user paused it, so it does not start again.
        precondition(queue.interrupt(a, keptBytes: 5, now: start) == nil && next(queue) == "b")

        // Between two tries there is nothing to wait for: it leaves with what it kept.
        var waiting = filled(title("a"), title("b"))
        let c = begin(&waiting)
        precondition(waiting.removeWaiting(where: { $0.taskId == 1 }) == nil, "a transfer has to be asked for its bytes")
        _ = waiting.fail(c, .cut, keptBytes: 700, now: start)
        precondition(waiting.removeWaiting(where: { $0.taskId == 99 }) == nil)
        precondition(waiting.removeWaiting(where: { $0.taskId == 1 })?.keptBytes == 700 && next(waiting) == "b")
    }

    static func pausesByFile() {
        // One still in line has no number to be paused by.
        var kept = title("b")
        kept.keptBytes = 700
        var queue = filled(title("a"), kept)
        let a = begin(&queue)
        precondition(queue.removeWaiting(where: { $0.destinationPath == "/d/none" }) == nil)
        precondition(queue.removeWaiting(where: { $0.destinationPath == "/d/a" }) == nil, "a transfer has to be asked for its bytes")
        let left = queue.removeWaiting(where: { $0.destinationPath == "/d/b" })
        precondition(left?.taskId == nil && left?.keptBytes == 700)
        precondition(queue.entries.map(\.id) == [a] && queue[a]!.state == .running)

        precondition(queue.pausing(where: { $0.destinationPath == "/d/b" }) == nil)
        precondition(queue.pausing(where: { $0.destinationPath == "/d/a" }) == a && queue[a]!.state == .pausing)
    }

    /// What the Live Activity says of a title, and whether its bar moves by itself.
    static func shown(_ queue: DownloadQueue, _ id: UUID) -> DownloadActivityState {
        queue[id]!.activityState
    }

    static func lockScreen() {
        // Asked for. iOS may hold it for minutes, and the first byte is all that tells.
        var queue = filled(title("a", estimated: 1000))
        let a = begin(&queue)
        precondition(shown(queue, a) == .queued)
        _ = queue.progressed(a, received: 400, expected: 2000, now: start)
        precondition(shown(queue, a) == .downloading && queue[a]!.activityBytes == 400)
        precondition(queue[a]!.activityTotal == 2000, "the server's size wins over the estimate")
        precondition(queue.shownTitle?.id == a)

        // The server is off: the bar stops at what is kept, whoever has the next try.
        _ = queue.fail(a, .unreachable, keptBytes: 300, now: start)
        precondition(shown(queue, a) == .waitingServer && queue[a]!.activityBytes == 300)
        precondition(queue.shownTitle?.id == a && queue[a]!.activityTotal == 2000)
        begin(&queue)
        precondition(shown(queue, a) == .waitingServer && queue.shownTitle?.id == a)
        // Its hour has passed and the app was there to start it: the server may still be off.
        _ = queue.fail(a, .cut, keptBytes: 300, now: start)
        begin(&queue, at: start + 1000)
        precondition(state(queue, a) == .running && shown(queue, a) == .waitingServer)
        _ = queue.progressed(a, received: 301, expected: 2000, now: start)
        precondition(shown(queue, a) == .downloading)

        // The disk is full, then it has room.
        _ = queue.fail(a, .noSpace, keptBytes: 301, now: start)
        precondition(shown(queue, a) == .noSpace && queue.shownTitle?.id == a)
        begin(&queue, free: 10 * gigabyte)
        precondition(state(queue, a) == .waiting && shown(queue, a) == .queued)
        _ = queue.progressed(a, received: 302, expected: 2000, now: start)
        precondition(shown(queue, a) == .downloading)

        // iOS stopped it: nobody waits for a server.
        _ = queue.interrupt(a, keptBytes: 302, now: start)
        begin(&queue)
        precondition(shown(queue, a) == .queued)
        _ = queue.fail(a, .unreachable, keptBytes: 302, now: start)
        _ = queue.interrupt(begin(&queue), keptBytes: 302, now: start)
        precondition(shown(queue, a) == .queued)

        // A conversion has nothing to go on from, and no size but the estimate.
        queue = filled(title("a", options: conversion, estimated: 1000))
        let converted = begin(&queue)
        _ = queue.progressed(converted, received: 400, expected: -1, now: start)
        precondition(queue[converted]!.activityTotal == 1000)
        _ = queue.fail(converted, .cut, keptBytes: 400, now: start)
        precondition(queue[converted]!.activityBytes == 0)

        // The wait outlives the process, and so does a queue saved before it was noted.
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let saved = try! encoder.encode(queue)
        let restored = try! JSONDecoder().decode(DownloadQueue.self, from: saved)
        precondition(shown(restored, converted) == .waitingServer)
        let older = String(decoding: saved, as: UTF8.self)
            .replacingOccurrences(of: ",\"waitsForServer\":true", with: "")
        precondition(!older.contains("waitsForServer"))
        let former = try! JSONDecoder().decode(DownloadQueue.self, from: Data(older.utf8))
        precondition(shown(former, converted) == .queued)
    }

    static func lockScreenOfAWaitingQueue() {
        // One that runs is what there is to show, not the one that waits behind it.
        var queue = filled(title("a"), title("b"))
        for _ in 1...6 { _ = queue.fail(begin(&queue), .unreachable, keptBytes: 0, now: start) }
        let a = queue.entries[0].id
        precondition(queue.shownTitle?.id == a)
        let b = begin(&queue)
        precondition(queue.shownTitle?.id == b && b != a)
        queue.remove(b)
        precondition(queue.shownTitle?.id == a)

        // iOS started the app again, without the user's headers. Its bar must not go on alone.
        queue = filled(title("a", needsAppHeaders: true, headers: ["X": "1"]))
        _ = queue.fail(begin(&queue), .unreachable, keptBytes: 0, now: start)
        precondition(queue.shownTitle != nil && queue.hasNext)
        queue = try! JSONDecoder().decode(DownloadQueue.self, from: JSONEncoder().encode(queue))
        precondition(next(queue, at: start + 1000) == nil, "only the app can start it")
        precondition(queue.shownTitle != nil && shown(queue, queue.shownTitle!.id) == .waitingServer)
        let cut = queue.shownTitle!.id
        queue.begin(cut, attempt: "found", notBefore: nil)
        _ = queue.progressed(cut, received: 10, expected: 100, now: start)
        _ = queue.interrupt(cut, keptBytes: 10, now: start)
        precondition(queue.shownTitle?.id == cut && shown(queue, cut) == .queued)
        precondition(queue.hasNext, "the activity stays for it")
        // One that never started has nothing on the lock screen to correct.
        queue = filled(title("a", needsAppHeaders: true))
        precondition(queue.shownTitle == nil && !queue.hasNext)
    }

    static func lockScreenAtTheEnd() {
        // The activity outlives a title for the next one, in line or in a long wait: iOS lets no
        // other start with the app closed. With nothing left it has to close.
        var queue = filled(title("a"), title("b"))
        let a = begin(&queue)
        queue.remove(a)
        precondition(queue.hasNext, "b is in line")
        let b = begin(&queue)
        queue.remove(b)
        precondition(!queue.hasNext, "nothing is left")

        queue = filled(title("a"), title("b"))
        for _ in 1...6 { _ = queue.fail(begin(&queue), .unreachable, keptBytes: 0, now: start) }
        let away = queue.entries[0].id
        queue.remove(begin(&queue))
        precondition(queue.hasNext && queue.shownTitle?.id == away, "a still waits")
        queue.remove(away)
        precondition(!queue.hasNext && queue.shownTitle == nil, "a was cancelled")

        // Given up, or cancelled with all the others.
        queue = filled(title("a"))
        _ = queue.fail(begin(&queue), .http(404), keptBytes: 0, now: start)
        precondition(!queue.hasNext)
        queue = filled(title("a"), title("b"))
        queue.removeAll()
        precondition(!queue.hasNext && queue.shownTitle == nil)
    }

    static func lockScreenWithTwoTransfers() {
        // iOS starts a long wait at its date, whatever else runs by then.
        var queue = filled(title("a"))
        for _ in 1...6 { _ = queue.fail(begin(&queue), .unreachable, keptBytes: 0, now: start) }
        let a = begin(&queue)
        try! queue.enqueue(title("b"))
        let b = begin(&queue)
        precondition(queue[a]!.hasTransfer && a != b)
        _ = queue.progressed(b, received: 10, expected: 100, now: start)
        _ = queue.progressed(a, received: 10, expected: 100, now: start)
        precondition(state(queue, a) == .running && state(queue, b) == .running)

        // The one that gets its bytes comes before the one that went quiet, whichever is first.
        precondition(queue.shownTitle?.id == a)
        _ = queue.progressed(b, received: 20, expected: 100, now: start + 14)
        _ = queue.lookForStalls(now: start + 15, inForeground: true)
        precondition(shown(queue, a) == .stalled && shown(queue, b) == .downloading)
        precondition(queue.shownTitle?.id == b, "a gets nothing")
        _ = queue.lookForStalls(now: start + 29, inForeground: true)
        precondition(shown(queue, b) == .stalled && queue.shownTitle?.id == a, "both are quiet")
        _ = queue.progressed(b, received: 30, expected: 100, now: start + 30)
        precondition(queue.shownTitle?.id == b)
        _ = queue.progressed(a, received: 20, expected: 100, now: start + 30)

        // The first to end leaves the activity to the other.
        queue.remove(a)
        precondition(queue.hasNext, "b still downloads")
        precondition(queue.shownTitle?.id == b && shown(queue, b) == .downloading)
        // Pausing, it has the same bytes until it is gone.
        _ = queue.pausing { $0.id == b }
        precondition(queue.shownTitle?.id == b && shown(queue, b) == .downloading)
        queue.remove(b)
        precondition(!queue.hasNext && queue.shownTitle == nil)
    }

    static func lockScreenWithMusic() {
        // A track is a transfer of the same queue, and nothing shows it.
        var track = title("track", options: nil)
        track.metadata = nil
        var queue = filled(title("a"), track)
        let a = begin(&queue)
        let playing = queue.entries[1].id
        queue.begin(playing, attempt: "track", notBefore: nil)
        _ = queue.progressed(playing, received: 10, expected: 100, now: start)
        _ = queue.fail(a, .unreachable, keptBytes: 0, now: start)
        precondition(queue.shownTitle?.id == a, "a waits, whatever the track does")
        queue.remove(a)
        precondition(!queue.hasNext && queue.shownTitle == nil, "a track leaves nothing to show")
    }

    static func lockScreenLeftWithMusic() {
        // a is over and its card stays for b, which a track keeps in line. Without b no event is
        // left to close it: the track has no card of its own.
        func use(_ queue: DownloadQueue) -> String {
            switch queue.activityUse {
            case .show(let entry): return entry.metadata!.itemId
            case .keep: return "keep"
            case .close: return "close"
            }
        }
        var track = title("track")
        track.metadata = nil
        var queue = filled(title("a"), track, title("b"), title("c"))
        let a = begin(&queue)
        precondition(use(queue) == "a")
        queue.remove(a)
        let playing = begin(&queue)
        precondition(queue[playing]!.metadata == nil && use(queue) == "keep", "b is in line")

        // Paused or cancelled, it leaves the queue the same way.
        precondition(queue.removeWaiting { $0.metadata?.itemId == "b" } != nil)
        precondition(use(queue) == "keep", "c is still in line")
        queue.remove(queue.entries.first { $0.metadata != nil }!.id)
        precondition(use(queue) == "close", "only the track is left, got \(use(queue))")
        precondition(!queue.hasNext && queue[playing] != nil)

        // One that waits for its server has the card, and one in line takes it over.
        try! queue.enqueue(title("d"))
        precondition(use(queue) == "keep")
        queue.remove(playing)
        _ = queue.fail(begin(&queue), .unreachable, keptBytes: 0, now: start)
        precondition(use(queue) == "d")
    }

    static func lockScreenDuringAWait() {
        func said(_ queue: DownloadQueue) -> DownloadActivitySnapshot {
            queue.activitySnapshot(of: queue.shownTitle!)
        }
        // The title that starts is not one of those behind it.
        var queue = filled(title("a"), title("b"))
        let a = begin(&queue)
        precondition(said(queue).queuedCount == 1)

        // No progress comes to correct a wait: all that changes in it has to be said.
        _ = queue.fail(a, .unreachable, keptBytes: 300, now: start)
        let waiting = said(queue)
        precondition(waiting.bytes == 300 && !waiting.replaces(waiting))
        try! queue.enqueue(title("c"))
        precondition(said(queue).queuedCount == 2 && said(queue).replaces(waiting), "one more behind it")
        let behind = said(queue)
        _ = queue.fail(a, .http(503), keptBytes: 300, now: start)
        precondition(said(queue).state == .waitingServer && said(queue).bytes == 0)
        precondition(said(queue).replaces(behind), "it starts over")

        // One that downloads is up to its progress.
        begin(&queue)
        _ = queue.progressed(a, received: 10, expected: 100, now: start)
        precondition(!said(queue).replaces(waiting))
    }

    static func lockScreenOfAQuietTransfer() {
        /// Gives the seconds until the next look.
        func look(_ queue: inout DownloadQueue, at seconds: TimeInterval, inForeground: Bool = true)
            -> TimeInterval?
        {
            queue.lookForStalls(now: start + seconds, inForeground: inForeground)
                .map { $0.timeIntervalSince(start + seconds) }
        }

        // Nothing to look for before the first byte: the title is queued.
        var queue = filled(title("a", estimated: 1000), title("b"))
        let a = begin(&queue)
        precondition(look(&queue, at: 0) == nil)

        // The server goes away: iOS tries again by itself and tells the app nothing.
        _ = queue.progressed(a, received: 200, expected: 1000, now: start)
        let downloading = queue.activitySnapshot(of: queue[a]!)
        precondition(look(&queue, at: 0) == 15)
        precondition(look(&queue, at: 14) == 1 && shown(queue, a) == .downloading)
        precondition(look(&queue, at: 15) == nil && shown(queue, a) == .stalled)
        // The bar stops where the download really is, and the lock screen is told.
        precondition(queue[a]!.activityBytes == 200 && queue.shownTitle?.id == a)
        precondition(queue.activitySnapshot(of: queue[a]!).replaces(downloading))
        // The transfer is the same one: nothing else starts, and it is no failure.
        precondition(state(queue, a) == .running && queue[a]!.tries == 0 && next(queue) == nil)
        precondition(!queue.isIdle && queue[a]!.reportedState == "running")

        // The first byte takes it back, and the silence counts from there.
        _ = queue.progressed(a, received: 201, expected: 1000, now: start + 100)
        precondition(shown(queue, a) == .downloading)
        precondition(look(&queue, at: 110) == 5 && shown(queue, a) == .downloading)

        // The phone is locked: iOS soon tells the app nothing more, whether it runs or not.
        precondition(look(&queue, at: 112, inForeground: false) == nil, "nothing left to look for")
        precondition(look(&queue, at: 115, inForeground: false) == nil)
        precondition(shown(queue, a) == .downloading, "a silence means nothing in the background")
        // The silence counts from the return, not from a byte that came in meanwhile.
        _ = queue.progressed(a, received: 202, expected: 1000, now: start + 116)
        precondition(look(&queue, at: 116, inForeground: false) == nil)
        precondition(look(&queue, at: 700) == 15 && shown(queue, a) == .downloading)
        precondition(look(&queue, at: 714) == 1 && shown(queue, a) == .downloading)
        precondition(look(&queue, at: 715) == nil && shown(queue, a) == .stalled)

        // Said before the phone was locked, it stays true until a byte comes in.
        precondition(look(&queue, at: 720, inForeground: false) == nil && shown(queue, a) == .stalled)
        precondition(look(&queue, at: 730) == nil && shown(queue, a) == .stalled)
        _ = queue.progressed(a, received: 203, expected: 1000, now: start + 731)
        precondition(look(&queue, at: 731) == 15 && shown(queue, a) == .downloading)

        // A failure says more, and a new try has nothing of the silence of the one before.
        _ = queue.fail(a, .unreachable, keptBytes: 100, now: start)
        precondition(shown(queue, a) == .waitingServer && queue[a]!.activityBytes == 100)
        _ = queue.progressed(begin(&queue), received: 101, expected: 1000, now: start + 800)
        precondition(shown(queue, a) == .downloading && look(&queue, at: 800) == 15)

        // The clock went back: no wait longer than the limit.
        precondition(look(&queue, at: 100) == 15)

        // After a new start of the app, counted from its first look.
        queue = try! JSONDecoder().decode(DownloadQueue.self, from: JSONEncoder().encode(queue))
        precondition(look(&queue, at: 4000, inForeground: false) == nil, "iOS woke it up")
        precondition(look(&queue, at: 5000) == 15 && shown(queue, a) == .downloading)
        precondition(look(&queue, at: 5015) == nil && shown(queue, a) == .stalled)

        // Asked for by a version that gave neither the limit nor the sentence.
        queue = filled(title("a", stallAfter: nil))
        let former = begin(&queue)
        _ = queue.progressed(former, received: 10, expected: 100, now: start)
        precondition(look(&queue, at: 100) == nil && shown(queue, former) == .downloading)
    }

    static func storage() throws {
        // Everything comes back but the user's headers.
        var queue = filled(
            title("a", needsAppHeaders: true, headers: ["X-Proxy": "witness"]), title("b"))
        let a = begin(&queue)
        _ = queue.fail(a, .unreachable, keptBytes: 0, now: start)
        let id = try! queue.enqueue(title("f"))
        queue.begin(id, attempt: "f", notBefore: nil)
        _ = queue.fail(id, .http(404), keptBytes: 0, now: start)
        let data = try JSONEncoder().encode(queue)
        precondition(data.range(of: Data("witness".utf8)) == nil)
        precondition(data.range(of: Data("a.example/f".utf8)) == nil, "the address holds the token")
        var copy = try JSONDecoder().decode(DownloadQueue.self, from: data)
        precondition(copy.entries.count == 2 && copy[a]!.headers == nil && copy[a]!.needsAppHeaders)
        precondition(copy[a]!.tries == 1 && copy[a]!.options == options)
        begin(&copy)
        precondition(copy.entries[1].taskId == 3, "a number JS knows was given again")
        // A failure is told once, and forgotten when the title is asked for again.
        precondition(copy.takeFailed() == [FailedDownload(
            itemId: "f", destinationPath: "/d/f", failure: .http(404), keptBytes: 0, failedAt: start)])
        precondition(copy.takeFailed().isEmpty)
        try! queue.enqueue(title("f"))
        precondition(queue.takeFailed().isEmpty)
    }
}
