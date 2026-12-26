import Foundation

struct Logger {
    static let shared = Logger()
    func log(_ message: String, type: String) {}
}

/// The audio engine checks https certificates as the video player does: on from the start, each load naming the CAs
/// iOS trusts for its server, a load that failed on a cached CA file tried once more, and no next track queued behind
/// the playing one when it needs another server's CAs (tls-ca-file is global in mpv).
@main
enum AudioTlsTests {
    static func expect<T: Equatable>(_ actual: T, _ expected: T, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() {
        var set: [String] = []
        let record: (String, String) -> Int32 = { name, value in
            set.append("\(name)=\(value)")
            return 0
        }
        let warn: (String) -> Void = { _ in }

        _ = AudioTls.configureAtCreate(record, warn: warn)
        expect(set, ["tls-verify=yes", "tls-ca-file="], "the check is on before the first load")

        var tls = AudioTls()
        set = []
        let cached = MpvTlsOptions.CaFileResolution(path: "/tmp/a_443.pem", fromCache: true, anchors: [Data([1])])
        let outcome = tls.prepare(url: "https://a.example/Audio/1/universal", caFile: { _ in cached },
                                  isCurrent: { true }, record, warn: warn)
        expect(outcome, .proceed, "a server iOS trusts loads")
        expect(set, ["tls-verify=yes", "tls-ca-file=/tmp/a_443.pem"], "the load names its server's CAs")

        expect(tls.canQueueBehind(next: "https://a.example/Audio/2/universal"), true, "same server: gapless")
        expect(tls.canQueueBehind(next: "https://b.example/Audio/2/universal"), false, "another server waits")
        expect(tls.canQueueBehind(next: "file:///var/cache/2.flac"), true, "a local file needs no CA")
        expect(tls.canQueueBehind(next: ""), false, "an address Foundation cannot read waits for its own load")

        expect(tls.shouldRetry(url: "https://a.example/Audio/1/universal"), true, "a cached CA file that failed is retried")
        expect(tls.shouldRetry(url: "https://a.example/Audio/1/universal"), false, "once")

        set = []
        let refused = tls.prepare(url: "https://c.example/Audio/3/universal", caFile: { _ in .unavailable },
                                  isCurrent: { true }, record, warn: warn)
        expect(refused, .refused, "a server iOS does not trust is refused")
        expect(set, ["tls-verify=yes", "tls-ca-file="], "and no CA file of another server vouches for it")

        let fresh = MpvTlsOptions.CaFileResolution(path: "/tmp/a_443.pem", fromCache: false, anchors: [Data([1])])
        _ = tls.prepare(url: "https://a.example/Audio/1/universal", caFile: { _ in fresh }, isCurrent: { true }, record, warn: warn)
        expect(tls.shouldRetry(url: "https://a.example/Audio/1/universal"), false, "a fresh CA file is not retried")

        _ = tls.prepare(url: "https://a.example/Audio/1/universal", caFile: { _ in cached }, isCurrent: { true }, record, warn: warn)
        tls.fileDidOpen()
        expect(tls.shouldRetry(url: "https://a.example/Audio/1/universal"), false, "an opened file is not retried")

        // B queued behind A on the same server opens on the CA file A's load set. If that file came from the cache and
        // the server changed its certificate, B gets the fresh attempt a load of its own would get, once.
        _ = tls.prepare(url: "https://a.example/Audio/1/universal", caFile: { _ in cached }, isCurrent: { true }, record, warn: warn)
        tls.fileDidOpen()
        tls.queuedFileStarted()
        expect(tls.shouldRetry(url: "https://a.example/Audio/2/universal"), true, "a queued file that failed is retried")
        expect(tls.shouldRetry(url: "https://a.example/Audio/2/universal"), false, "once")
        tls.queuedFileStarted()
        tls.fileDidOpen()
        expect(tls.shouldRetry(url: "https://a.example/Audio/3/universal"), false, "a queued file that opened is not retried")
        // A CA file fetched for A's load is no fresher for B, which can start hours later: a load of B would read it
        // from the cache, and gets the same attempt.
        _ = tls.prepare(url: "https://a.example/Audio/1/universal", caFile: { _ in fresh }, isCurrent: { true }, record, warn: warn)
        tls.fileDidOpen()
        tls.queuedFileStarted()
        expect(tls.shouldRetry(url: "https://a.example/Audio/2/universal"), true, "a queued file on A's fresh CA file is retried")

        // A's load failed on stale CAs and went again with fresh ones. B queued behind it fails with no change since:
        // compared with the CAs from before the retry, the same file looked new, and B was opened a second time.
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("audio-tls-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let server = URL(string: "https://a.example/Audio/1/universal")!
        var chain = [Data([9]), Data([1])]
        let trust = MpvTrustAnchors(cacheDirectory: directory, probe: { _ in chain }, log: { _, _ in })
        _ = tls.prepare(url: server.absoluteString, caFile: { trust.caFile(for: $0) }, isCurrent: { true }, record, warn: warn)
        chain = [Data([9]), Data([2])]
        let refreshed = trust.refreshIfChanged(for: server, previousAnchors: tls.anchors)
        expect(refreshed?.anchors, [Data([2])], "new CAs are worth a retry")
        tls.refreshed(anchors: refreshed!.anchors)
        tls.queuedFileStarted()
        expect(trust.refreshIfChanged(for: server, previousAnchors: tls.anchors), nil, "the same CAs are not, for B")

        let stopped = tls.prepare(url: "https://a.example/Audio/1/universal", caFile: { _ in cached },
                                  isCurrent: { false }, record, warn: warn)
        expect(stopped, .stopped, "a load replaced while the server was checked is dropped")

        print("PASS: audio TLS (20 checks)")
    }
}
