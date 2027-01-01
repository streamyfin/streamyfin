import Foundation

@main
enum DownloadTaskStoreTests {
    static let suite = "streamyfin-download-task-store-\(UUID().uuidString)"
    static let defaults = UserDefaults(suiteName: suite)!
    static let documents = URL(fileURLWithPath: "/containers/new/Documents", isDirectory: true)
    static let prefix = "com.fredrikburmester.streamyfin.backgrounddownloader."

    static func store() -> DownloadTaskStore {
        DownloadTaskStore(defaults: defaults, documents: documents)
    }

    static func entry(_ destination: String, options: DownloadOptions?, createdAt: Date) -> DownloadEntry {
        DownloadEntry(
            url: "https://a.example\(destination)", destinationPath: destination, metadata: nil,
            options: options, needsAppHeaders: false, headers: nil, createdAt: createdAt)
    }

    static func main() {
        defer { defaults.removePersistentDomain(forName: suite) }
        let now = Date()
        let old = now.addingTimeInterval(-8 * 24 * 60 * 60)
        // Nothing there is not an empty queue: the transfers of the session are not to be ended.
        precondition(store().load(now: now) == nil)

        // What the version before left: a transfer by its number, and the titles behind it. The
        // dates are those JSONEncoder writes, in seconds since 2001.
        let date = now.timeIntervalSinceReferenceDate
        let metadata = """
            {"itemId":"i1","title":"T","subtitle":"","estimatedTotalBytes":5,"labels":{"queued":"Q"}}
            """
        let formerTasks = Data("""
            {"12":{"url":"https://a.example/1","destinationPath":"/containers/old/Documents/1.mp4",\
            "metadata":\(metadata),"createdAt":\(date)},
            "3":{"url":"https://a.example/0","destinationPath":"/containers/old/Documents/0.mp4",\
            "createdAt":\(old.timeIntervalSinceReferenceDate)}}
            """.utf8)
        defaults.set(formerTasks, forKey: prefix + "tasks")
        defaults.set(Data("""
            [{"url":"https://a.example/2","destinationPath":"/containers/old/Documents/2.mp4",\
            "createdAt":\(date)},{"url":"https://a.example/3","createdAt":\(date)}]
            """.utf8), forKey: prefix + "queue")

        var queue = store().load(now: now)!
        precondition(queue.entries.map(\.url) == [
            "https://a.example/1", "https://a.example/2", "https://a.example/3",
        ])
        let running = queue.id(attempt: nil, sessionTaskId: 12)!
        precondition(queue[running]!.state == .running && queue[running]!.taskId == 12)
        precondition(queue[running]!.metadata?.itemId == "i1")
        // The update moved the container (AppContainerPath.swift).
        precondition(queue[running]!.destinationPath == "/containers/new/Documents/1.mp4")
        precondition(queue.nextStart(now: now, freeSpace: 0) == nil)
        // Once only, or a finished download would come back at the next launch.
        precondition(defaults.object(forKey: prefix + "tasks") == nil)
        precondition(defaults.object(forKey: prefix + "queue") == nil)

        // The app can end before the former lists go. Adopted again, the title would be there twice,
        // and the second one would wait for good for a transfer that has ended.
        defaults.set(formerTasks, forKey: prefix + "tasks")
        precondition(store().load(now: now)!.entries.map(\.url) == queue.entries.map(\.url))

        queue.remove(running)
        store().save(queue)
        queue = store().load(now: now)!
        precondition(queue.entries.map(\.url) == ["https://a.example/2", "https://a.example/3"])

        // A title with options waits as long as it takes. Without them nothing ends it but its
        // transfer, and one the system lost would hold the queue for good.
        let options = DownloadOptions(
            transcoded: false, allowMetered: true, retryLimit: 5, retryDelays: [1], retryInterval: 60)
        queue = DownloadQueue()
        try! queue.enqueue(entry("/containers/new/Documents/a", options: options, createdAt: old))
        try! queue.enqueue(entry("/containers/new/Documents/b", options: nil, createdAt: old))
        try! queue.enqueue(entry("/containers/new/Documents/c", options: nil, createdAt: now))
        store().save(queue)
        precondition(store().load(now: now)!.entries.map(\.destinationPath) == [
            "/containers/new/Documents/a", "/containers/new/Documents/c",
        ])

        // A new process says of a title what was saved of it: with its first byte in, it leaves what
        // the lock screen measured since alone. Without it, the title would go back to "queued".
        queue = DownloadQueue()
        let first = try! queue.enqueue(
            entry("/containers/new/Documents/a", options: options, createdAt: now))
        queue.begin(first, attempt: "one", notBefore: nil)
        let measured = DownloadActivitySnapshot(
            state: .downloading, bytes: 50, total: 100, queuedCount: 0)
        func saysAgain() -> Bool {
            store().save(queue)
            let restored = store().load(now: now)!
            return restored.activitySnapshot(of: restored[first]!).replaces(measured)
        }
        precondition(saysAgain())
        _ = queue.progressed(first, received: 1, expected: 100, now: now)
        precondition(!saysAgain())

        defaults.set(Data("damaged".utf8), forKey: prefix + "titles")
        precondition(store().load(now: now) == nil)
        precondition(defaults.data(forKey: prefix + "titles") == Data("damaged".utf8))
        // An empty queue that was read is one.
        store().save(DownloadQueue())
        precondition(store().load(now: now)?.entries.isEmpty == true)

        // The name resume data is kept under does not change with the container.
        for path in ["/containers/new/Documents/1.mp4", "/containers/old/Documents/1.mp4",
                     "/private/containers/new/Documents/1.mp4"] {
            precondition(AppContainerPath.place(of: path, documents: documents) == "Documents/1.mp4", path)
        }
        precondition(AppContainerPath.place(of: "https://a.example/x", documents: documents)
            == "https://a.example/x")
        print("DownloadTaskStore checks passed")
    }
}
