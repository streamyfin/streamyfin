import CryptoKit
import Foundation

/// Cancels a real transfer half way, for resume data as the system writes it.
final class HalfDownload: NSObject, URLSessionDownloadDelegate {
    private let done = DispatchSemaphore(value: 0)
    private var data: Data?

    static func resumeData(from url: URL, headers: [String: String]) -> Data? {
        let delegate = HalfDownload()
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        var request = URLRequest(url: url)
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        session.downloadTask(with: request).resume()
        precondition(delegate.done.wait(timeout: .now() + 20) == .success, "no resume data in time")
        session.invalidateAndCancel()
        return delegate.data
    }

    func urlSession(
        _ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData: Int64,
        totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
    ) {
        guard totalBytesWritten > 1_000_000, data == nil else { return }
        downloadTask.cancel { data in
            self.data = data
            self.done.signal()
        }
    }

    func urlSession(
        _ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo: URL
    ) {}
}

@main
enum ResumeDataStoreTests {
    static let files = FileManager.default
    static let directory = files.temporaryDirectory
        .appendingPathComponent("resume-data-\(UUID().uuidString)", isDirectory: true)
    static let key = SymmetricKey(size: .bits256)
    static let secret = Data("witness-of-the-proxy".utf8)

    static func store(_ key: SymmetricKey? = key) -> ResumeDataStore {
        ResumeDataStore(directory: directory, key: { key })
    }

    static func stored() -> [URL] {
        (try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
    }

    static func contents(_ file: URL) -> Data { try! Data(contentsOf: file) }

    static func main() throws {
        defer { try? files.removeItem(at: directory) }

        // Read back as it was, once.
        precondition(store().save(secret, for: "Documents/a.mp4"))
        precondition(store().take(for: "Documents/a.mp4") == secret)
        precondition(store().take(for: "Documents/a.mp4") == nil)
        precondition(stored().isEmpty)

        // On disk, neither the headers nor the name of the title.
        precondition(store().save(secret, for: "Documents/a.mp4"))
        let file = stored()[0]
        precondition(contents(file).range(of: secret) == nil)
        precondition(!file.lastPathComponent.contains("a.mp4"))
        let values = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
        precondition(values.isExcludedFromBackup == true)

        // One title does not touch another, and a new pause replaces the old one.
        precondition(store().save(Data("b".utf8), for: "Documents/b.mp4"))
        precondition(store().save(Data("a2".utf8), for: "Documents/a.mp4"))
        precondition(stored().count == 2)
        precondition(store().take(for: "Documents/a.mp4") == Data("a2".utf8))
        store().delete(for: "Documents/b.mp4")
        precondition(stored().isEmpty)

        // Without its key, with another, or damaged: start over, and nothing is left behind.
        precondition(!store(nil).save(secret, for: "x") && stored().isEmpty)
        for reader in [store(nil), store(SymmetricKey(size: .bits256))] {
            precondition(store().save(secret, for: "x"))
            precondition(reader.take(for: "x") == nil && stored().isEmpty)
        }
        precondition(store().save(secret, for: "x"))
        try Data("damaged".utf8).write(to: stored()[0])
        precondition(store().take(for: "x") == nil && stored().isEmpty)
        // A file put in the place of another title's is refused.
        precondition(store().save(secret, for: "x"))
        let place = stored()[0]
        precondition(store().save(secret, for: "y"))
        let other = stored().first { $0.lastPathComponent != place.lastPathComponent }!
        try files.removeItem(at: other)
        try files.moveItem(at: place, to: other)
        precondition(store().take(for: "y") == nil && stored().isEmpty)

        // Seven days, whoever left it there.
        precondition(store().save(secret, for: "old") && store().save(secret, for: "new"))
        let day: TimeInterval = 24 * 60 * 60
        store().sweep(now: Date().addingTimeInterval(6 * day))
        precondition(stored().count == 2)
        for old in stored() {
            try files.setAttributes(
                [.modificationDate: Date().addingTimeInterval(-8 * day)], ofItemAtPath: old.path)
            break
        }
        store().sweep(now: Date())
        precondition(stored().count == 1)
        store().deleteAll()
        precondition(stored().isEmpty)
        store().sweep(now: Date())
        // Also for an app that was never launched again since, so never swept.
        precondition(store().save(secret, for: "old"))
        try files.setAttributes(
            [.modificationDate: Date().addingTimeInterval(-8 * day)], ofItemAtPath: stored()[0].path)
        precondition(store().take(for: "old") == nil, "older than seven days, still used")
        precondition(stored().isEmpty)

        // What the system writes: the bytes it kept, and the headers of the request in clear.
        precondition(ResumeDataStore.keptBytes(in: Data("nothing".utf8)) == 0)
        let address = URL(string: ProcessInfo.processInfo.environment["DOWNLOAD_URL"]!)!
        let real = HalfDownload.resumeData(
            from: address, headers: ["X-Proxy": String(decoding: secret, as: UTF8.self)])!
        precondition(ResumeDataStore.keptBytes(in: real) > 1_000_000)
        precondition(real.range(of: secret) != nil, "the headers are no longer in there, look again")
        precondition(store().save(real, for: "real"))
        precondition(contents(stored()[0]).range(of: secret) == nil)
        precondition(store().take(for: "real") == real)
        print("ResumeDataStore checks passed")
    }
}
