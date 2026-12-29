import Foundation

struct Logger {
    static let shared = Logger()
    func log(_ message: String, type: String) {}
}

@main
enum MpvTlsOptionsTests {
    static func expect<T: Equatable>(_ actual: T, _ expected: T, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() throws {
        var set: [String] = []
        var warnings: [String] = []
        let record: (String, String) -> Int32 = { name, value in
            set.append("\(name)=\(value)")
            return 0
        }
        let path = "/tmp/mpv-ca/host_443.pem"
        let applied = MpvTlsOptions.apply(caFile: path, record) { warnings.append($0) }
        expect(applied, true, "mpv accepted both TLS options")
        expect(set, ["tls-verify=yes", "tls-ca-file=\(path)"], "options with a CA file")
        expect(warnings, [], "no warning when mpv takes them")

        for refusedOption in ["tls-verify", "tls-ca-file"] {
            set = []
            warnings = []
            let applied = MpvTlsOptions.apply(caFile: nil, { name, value in
                _ = record(name, value)
                return name == refusedOption ? -5 : 0
            }) { warnings.append($0) }
            expect(applied, false, "a refused \(refusedOption) fails TLS setup")
            expect(set, ["tls-verify=yes", "tls-ca-file="], "always attempt both options")
            expect(warnings.count, 1, "one warning per refused option")
            expect(warnings.first?.contains(refusedOption), true, "the warning names the refused option")
        }

        let https = URL(string: "https://media.example/stream")!
        let http = URL(string: "http://media.example/stream")!
        let local = URL(fileURLWithPath: "/var/mobile/a.mkv")
        var steps: [String] = []
        for (url, file, options, outcome): (URL, String?, [String], MpvTlsOptions.PrepareLoadOutcome) in [
            (https, path, ["tls-verify=yes", "tls-ca-file=\(path)"], .proceed),
            (http, nil, ["tls-verify=no", "tls-ca-file="], .proceed),
            (URL(string: "HTTP://media.example/stream")!, nil, ["tls-verify=no", "tls-ca-file="], .proceed),
            (local, nil, ["tls-verify=yes", "tls-ca-file="], .proceed),
            (https, nil, ["tls-verify=yes", "tls-ca-file="], .refused),
        ] {
            set = []
            steps = []
            let prepared = MpvTlsOptions.prepareLoad(of: url, caFile: { primary in
                expect(primary, url, "resolve trust for the video's URL")
                steps.append("probe")
                return file
            }, isCurrent: {
                steps.append("current?")
                return true
            }, record) { warnings.append($0) }
            expect(prepared, outcome, "load readiness for \(url) with CA file \(file ?? "nil")")
            expect(set, options, "options for \(url)")
            expect(steps, ["probe", "current?"], "check whether the load is current after the probe")
        }

        set = []
        let stopped = MpvTlsOptions.prepareLoad(of: https, caFile: { _ in path },
                                                isCurrent: { false }, record) { warnings.append($0) }
        expect(stopped, .stopped, "a superseded load stops after the probe")
        expect(set, [], "a superseded load leaves TLS options alone")
        for refusedOption in ["tls-verify", "tls-ca-file"] {
            let refused = MpvTlsOptions.prepareLoad(of: https, caFile: { _ in path },
                                                    isCurrent: { true }, { name, _ in
                name == refusedOption ? -5 : 0
            }) { warnings.append($0) }
            expect(refused, .refused, "a load fails closed when mpv refuses \(refusedOption)")
        }

        for (first, second, same) in [
            (https, URL(string: "HTTPS://MEDIA.example:443/subtitle.srt")!, true),
            (http, URL(string: "http://media.example:80/subtitle.srt")!, true),
            (https, URL(string: "https://subtitles.example/subtitle.srt")!, false),
            (https, URL(string: "https://media.example:8443/subtitle.srt")!, false),
            (https, URL(string: "http://media.example:443/subtitle.srt")!, false),
            (https, local, false),
            (local, local, false),
            (URL(string: "https:///a")!, URL(string: "https:///b")!, false),
        ] {
            expect(MpvTlsOptions.sameOrigin(first, second), same, "origin comparison for \(first) and \(second)")
        }

        for (flag, expectedGeneration, result): (String, UInt?, String) in [
            ("select", 2, "select"),
            ("select", 1, "auto"),
            ("select", nil, "select"),
            ("auto", 1, "auto"),
            ("cached", 1, "cached"),
        ] {
            expect(MpvTlsOptions.subtitleAddFlag(flag, expectedGeneration: expectedGeneration, currentGeneration: 2),
                   result, "only a superseded explicit selection is downgraded")
        }

        for (path, filename) in [
            ("/tracks/English.srt?ApiKey=abc", "English.srt"),
            ("/My%20Sub.vtt", "My Sub.vtt"),
            ("/English.srt#track", "English.srt"),
            ("/a%2Fb%5Cc%00%0D%0A.srt", "abc.srt"),
            ("/%00.srt", "subtitle.srt"),
            ("", "subtitle"),
            ("/", "subtitle"),
            ("/.", "subtitle"),
            ("/..", "subtitle"),
        ] {
            let url = URL(string: "https://sub.example" + path)!
            expect(MpvTlsOptions.subtitleFilename(for: url), filename, "subtitle filename for \(path)")
        }

        // Only https has a certificate to check; the port is part of the server.
        expect(MpvTlsOptions.serverKey(for: URL(string: "https://media.example:8920/Videos/a/stream")!),
               "media.example:8920", "https with a port")
        expect(MpvTlsOptions.serverKey(for: URL(string: "HTTPS://media.example/Videos/a/stream")!),
               "media.example:443", "https on its default port")
        expect(MpvTlsOptions.serverKey(for: URL(string: "http://media.example:8096/Videos/a/stream")!), nil, "http")
        expect(MpvTlsOptions.serverKey(for: URL(fileURLWithPath: "/var/mobile/a.mkv")), nil, "a downloaded file")

        // What mpv trusts is what iOS anchored the chain to: everything above the
        // server's own certificate, or that certificate alone when the user trusts it
        // directly (a self-signed server installed as a profile).
        let leaf = Data([1]), intermediate = Data([2]), root = Data([3])
        expect(MpvTlsOptions.anchors(ofChain: [leaf, intermediate, root]), [intermediate, root], "a CA-issued chain")
        expect(MpvTlsOptions.anchors(ofChain: [leaf]), [leaf], "a self-signed server")
        expect(MpvTlsOptions.anchors(ofChain: []), [], "no chain")

        // PEM as GnuTLS reads it: base64 in 64-character lines between the markers.
        let der = Data((0..<100).map { UInt8($0) })
        let b64 = der.base64EncodedString()
        let lines = stride(from: 0, to: b64.count, by: 64).map { start -> String in
            let from = b64.index(b64.startIndex, offsetBy: start)
            return String(b64[from..<(b64.index(from, offsetBy: 64, limitedBy: b64.endIndex) ?? b64.endIndex)])
        }
        expect(lines.map(\.count), [64, 64, 8], "100 bytes make three base64 lines")
        let expectedPem = "-----BEGIN CERTIFICATE-----\n" + lines.joined(separator: "\n") + "\n-----END CERTIFICATE-----\n"
        expect(MpvTlsOptions.pem(of: [der]), expectedPem, "one certificate")
        expect(MpvTlsOptions.pem(of: [der, der]), expectedPem + expectedPem, "two certificates")

        for (url, cached, retried, opened, shouldRetry) in [
            (https, true, false, false, true),
            (https, false, false, false, false),
            (https, true, true, false, false),
            (https, true, false, true, false),
            (http, true, false, false, false),
            (local, true, false, false, false),
        ] {
            expect(MpvTlsOptions.shouldRetryAfterTlsFailure(url: url, usedCachedCaFile: cached, alreadyRetried: retried,
                                                            fileOpened: opened),
                   shouldRetry, "TLS retry for \(url), cached=\(cached), retried=\(retried), opened=\(opened)")
        }

        print("MpvTlsOptionsTests passed")
        try testTrustAnchors()
        for refreshing in [false, true] { testRefusalDuringProbe(refreshing: refreshing) }
        testRefusalAfterAnotherAnswer()
        try testRefreshesCrossing()
        testRefreshLeavesThePlayersQueueFree()
        print("MpvTrustAnchors tests passed")
    }

    static func expectPEM(_ path: String?, _ anchors: [Data], _ label: String) throws {
        guard let path else { preconditionFailure("\(label): missing CA file") }
        let contents = try String(contentsOfFile: path, encoding: .utf8)
        expect(contents, MpvTlsOptions.pem(of: anchors), label)
    }

    static func testTrustAnchors() throws {
        let fileManager = FileManager.default
        let directory = fileManager.temporaryDirectory
            .appendingPathComponent("mpv-trust-anchors-\(UUID().uuidString)", isDirectory: true)
        defer { try? fileManager.removeItem(at: directory) }
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)

        let videoURL = URL(string: "https://media.example/stream")!
        let videoLeaf = Data([1]), intermediate = Data([2]), videoCA = Data([3]), newCA = Data([4])
        var chain: [Data]?
        var probes: [URL] = []
        var warnings: [String] = []
        let cache = MpvTrustAnchors(cacheDirectory: directory, probe: { url in
            probes.append(url)
            return chain
        }, log: { message, type in
            if type == "Warn" { warnings.append(message) }
        })
        let refusedLine = "iOS does not trust the stream's server, or could not reach it: mpv will not open it"

        let unavailable = MpvTlsOptions.CaFileResolution(path: nil, fromCache: false, anchors: [])
        expect(cache.caFile(for: videoURL), unavailable, "iOS does not trust the video server")
        expect(probes, [videoURL], "only the video server is probed")
        expect(warnings, [refusedLine], "no answer and nothing cached: the log says mpv will not open it")
        expect(try fileManager.contentsOfDirectory(atPath: directory.path), [], "untrusted video produces no CA file")

        chain = [videoLeaf, intermediate, videoCA]
        probes.removeAll()
        let fresh = cache.caFile(for: videoURL)
        try expectPEM(fresh.path, [intermediate, videoCA], "the video server's trusted CA chain")
        expect(fresh.fromCache, false, "first trusted resolution comes from a fresh probe")
        expect(probes, [videoURL], "the server is probed again after trust fails")
        let path = fresh.path!
        expect(URL(fileURLWithPath: path).deletingLastPathComponent().path, directory.path,
               "the PEM is written inside the injected cache directory")

        probes.removeAll()
        let cached = MpvTlsOptions.CaFileResolution(path: path, fromCache: true, anchors: [intermediate, videoCA])
        let load = cache.caFile(for: videoURL)
        expect(load, cached, "reuse the video server's CA file")
        let oldAnchors = load.anchors
        try fileManager.removeItem(atPath: path)
        expect(cache.caFile(for: videoURL), cached, "rebuild an evicted PEM from cached anchors")
        try expectPEM(path, [intermediate, videoCA], "the rebuilt PEM has identical contents")
        expect(probes, [], "cached anchors require no probe")

        chain = [Data([5]), intermediate, videoCA]
        expect(cache.refreshIfChanged(for: videoURL, previousAnchors: oldAnchors), nil,
               "a renewed leaf with the same CA does not warrant a retry")
        expect(probes, [videoURL], "refresh checks trust even when it does not warrant a retry")
        chain = [videoLeaf, newCA]
        let newAnchors = [newCA]
        let rotatedPath = cache.refreshIfChanged(for: videoURL, previousAnchors: oldAnchors)?.path
        try expectPEM(rotatedPath, newAnchors, "a rotated CA warrants a retry with the new PEM")
        expect(rotatedPath == path, false, "a rotated CA gets its own PEM file")
        try expectPEM(path, [intermediate, videoCA], "the previous CA file keeps the old anchors")
        try expectPEM(cache.refreshIfChanged(for: videoURL, previousAnchors: oldAnchors)?.path, newAnchors,
                      "a load using the old CA retries after another caller already rotated the cache")
        expect(cache.refreshIfChanged(for: videoURL, previousAnchors: newAnchors), nil,
               "a load already using the new CA skips the retry")

        // A network drop fails a load like a changed certificate does. The check after it emptied the cache, and the
        // next load was refused as if iOS did not trust the server.
        probes.removeAll()
        warnings.removeAll()
        chain = nil
        expect(cache.refreshIfChanged(for: videoURL, previousAnchors: newAnchors), nil,
               "a server that cannot be reached warrants no retry")
        expect(warnings, ["The stream's server did not answer: keeping the CAs it had"],
               "the log does not say mpv will not open a server whose CAs are kept")
        expect(probes, [videoURL], "the server was asked again")
        expect(cache.caFile(for: videoURL),
               MpvTlsOptions.CaFileResolution(path: rotatedPath, fromCache: true, anchors: newAnchors),
               "the next load keeps the CAs trusted before the network dropped")
        expect(probes, [videoURL], "the next load does not wait for the server")

        // It did answer, and iOS refuses its certificate now: what iOS trusted before no longer stands.
        probes.removeAll()
        warnings.removeAll()
        chain = []
        expect(cache.refreshIfChanged(for: videoURL, previousAnchors: newAnchors), nil,
               "a certificate iOS refuses warrants no retry")
        expect(warnings, [refusedLine], "the log says mpv will not open a server iOS refuses")
        expect(cache.caFile(for: videoURL), unavailable, "the next load is refused")
        expect(probes, [videoURL, videoURL], "after iOS was asked again")

        probes.removeAll()
        chain = nil
        cache.invalidateAll()
        expect(cache.caFile(for: videoURL), unavailable, "foreground invalidation picks up revoked iOS trust")
        expect(probes, [videoURL], "revocation forces a probe even with a PEM on disk")

        let finished = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            defer { finished.signal() }
            do {
                for refreshing in [false, true] {
                    let probeDirectory = directory.appendingPathComponent("probe-\(refreshing)", isDirectory: true)
                    try testInvalidationDuringProbe(in: probeDirectory, refreshing: refreshing)
                }
            } catch {
                preconditionFailure("invalidation during the video probe: \(error)")
            }
        }
        expect(finished.wait(timeout: .now() + 10), .success, "invalidation during a probe must not deadlock")
    }

    static func testInvalidationDuringProbe(in directory: URL, refreshing: Bool) throws {
        let fileManager = FileManager.default
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        let videoURL = URL(string: "https://media.example/stream")!
        let videoLeaf = Data([1]), oldCA = Data([2]), newCA = Data([3])
        var probes: [URL] = []
        weak var liveCache: MpvTrustAnchors?
        let cache = MpvTrustAnchors(cacheDirectory: directory, probe: { url in
            probes.append(url)
            if probes.count == 1 {
                liveCache!.invalidateAll()
                return [videoLeaf, oldCA]
            }
            expect(try? fileManager.contentsOfDirectory(atPath: directory.path), [],
                   "the invalidated chain must not be written to disk")
            return [videoLeaf, newCA]
        }, log: { _, _ in })
        liveCache = cache

        if refreshing {
            let path = cache.refreshIfChanged(for: videoURL, previousAnchors: [oldCA])?.path
            expect(probes, [videoURL, videoURL], "invalidation during a refresh re-probes the same server once")
            try expectPEM(path, [newCA], "the refresh discards the stale anchors")
            return
        }
        let resolution = cache.caFile(for: videoURL)
        expect(probes, [videoURL, videoURL], "invalidation re-probes the same server once")
        expect(resolution.fromCache, false, "the retried resolution uses a fresh chain")
        try expectPEM(resolution.path, [newCA], "the stale anchors are discarded")
    }

    /// iOS refuses the server while an older handshake, which it had trusted, is still on its way back.
    static func testRefusalDuringProbe(refreshing: Bool) {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("mpv-trust-refusal-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let videoURL = URL(string: "https://media.example/stream")!
        let otherURL = URL(string: "https://other.example/stream")!
        let trusted = [Data([1]), Data([2])]
        var probes: [URL] = []
        weak var liveCache: MpvTrustAnchors?
        let cache = MpvTrustAnchors(cacheDirectory: directory, probe: { url in
            probes.append(url)
            if url == otherURL {
                if probes.count == 1 { return trusted }
                expect(liveCache!.refreshIfChanged(for: videoURL, previousAnchors: []), nil, "iOS refuses the video server")
                return trusted
            }
            guard probes.count == 1 else { return [] }
            expect(liveCache!.refreshIfChanged(for: videoURL, previousAnchors: []), nil, "iOS refuses the server meanwhile")
            return trusted
        }, log: { _, _ in })
        liveCache = cache

        let path = refreshing ? cache.refreshIfChanged(for: videoURL, previousAnchors: [])?.path
            : cache.caFile(for: videoURL).path
        expect(path, nil, "the older answer does not bring the refused CAs back (refreshing: \(refreshing))")
        expect(probes, [videoURL, videoURL, videoURL], "the server is asked once more instead")
        expect(cache.caFile(for: videoURL).path, nil, "nor are they left for the next load")

        probes.removeAll()
        expect(cache.caFile(for: otherURL).path != nil, true, "another server is trusted")
        expect(cache.refreshIfChanged(for: otherURL, previousAnchors: []) != nil, true, "and stays so when this one is refused")
        expect(probes, [otherURL, otherURL, videoURL], "without being asked again")
    }

    /// iOS refuses the server in a first load's handshake, after another check of it was answered and cached.
    static func testRefusalAfterAnotherAnswer() {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("mpv-trust-late-refusal-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let videoURL = URL(string: "https://media.example/stream")!
        var probes = 0
        weak var liveCache: MpvTrustAnchors?
        let cache = MpvTrustAnchors(cacheDirectory: directory, probe: { _ in
            probes += 1
            if probes == 1 {
                expect(liveCache!.refreshIfChanged(for: videoURL, previousAnchors: []) != nil, true,
                       "the other check is answered meanwhile")
                return []
            }
            return probes == 2 ? [Data([1]), Data([2])] : []
        }, log: { _, _ in })
        liveCache = cache

        expect(cache.caFile(for: videoURL).path, nil, "a refused load does not open with the CAs cached meanwhile")
        expect(probes, 2, "a refusal is final: the server is not asked again for this load")
        expect(cache.caFile(for: videoURL).path, nil, "nor does the next load")
        expect(probes, 3, "which asks the server itself")
    }

    /// Two refreshes of one server cross while its certificate changes: the first to ask is the last to be answered.
    static func testRefreshesCrossing() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("mpv-trust-crossing-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let videoURL = URL(string: "https://media.example/stream")!
        let leaf = Data([1]), oldCA = Data([2]), newCA = Data([3])
        var probes = 0
        weak var liveCache: MpvTrustAnchors?
        let cache = MpvTrustAnchors(cacheDirectory: directory, probe: { _ in
            probes += 1
            guard probes == 1 else { return [leaf, newCA] }
            expect(liveCache!.refreshIfChanged(for: videoURL, previousAnchors: [oldCA]) != nil, true,
                   "the second refresh gets the new CA")
            return [leaf, oldCA]
        }, log: { _, _ in })
        liveCache = cache

        let path = cache.refreshIfChanged(for: videoURL, previousAnchors: [oldCA])?.path
        try expectPEM(path, [newCA], "the older answer does not replace the newer one")
        expect(probes, 3, "the server is asked once more instead")
        try expectPEM(cache.caFile(for: videoURL).path, [newCA], "the next load keeps the newer CA")
        expect(probes, 3, "without asking again")
    }

    /// A server that does not answer takes ten seconds to give up on. A player's queue carries its pause, its stop and
    /// its next load: it must run meanwhile.
    static func testRefreshLeavesThePlayersQueueFree() {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("mpv-trust-refresh-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let videoURL = URL(string: "https://media.example/stream")!
        let queue = DispatchQueue(label: "player")
        let asked = DispatchSemaphore(value: 0), answer = DispatchSemaphore(value: 0)
        let ran = DispatchSemaphore(value: 0), done = DispatchSemaphore(value: 0)
        let cache = MpvTrustAnchors(cacheDirectory: directory, probe: { _ in
            asked.signal()
            answer.wait()
            return [Data([1]), Data([2])]
        }, log: { _, _ in })
        var refreshed: String?

        queue.async {
            cache.refreshIfChanged(for: videoURL, previousAnchors: [Data([3])], on: queue) { fresh in
                dispatchPrecondition(condition: .onQueue(queue))
                refreshed = fresh?.path
                done.signal()
            }
        }
        // Only once the server is being asked: sooner, the queue would run ahead of a check made on it.
        let started = asked.wait(timeout: .now() + 5)
        queue.async { ran.signal() }
        let free = ran.wait(timeout: .now() + 1)
        // Before any expectation, so that a failure leaves nothing waiting.
        answer.signal()
        expect(started, .success, "the server is asked")
        expect(free, .success, "the player's queue runs while the server is asked")
        expect(done.wait(timeout: .now() + 5), .success, "the answer comes back on the player's queue")
        expect(refreshed != nil, true, "the new CA file comes with it")
    }
}
