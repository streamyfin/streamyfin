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
        // mpv on iOS checked no certificate at all: tls-verify is always on, with the
        // CAs iOS trusts for the stream's server.
        var set: [String] = []
        var warnings: [String] = []
        let record: (String, String) -> Int32 = { name, value in set.append("\(name)=\(value)"); return 0 }
        MpvTlsOptions.apply(caFile: "/tmp/mpv-ca/host_443.pem", record) { warnings.append($0) }
        expect(set, ["tls-verify=yes", "tls-ca-file=/tmp/mpv-ca/host_443.pem"], "options with a CA file")
        expect(warnings, [], "no warning when mpv takes them")

        // No CA file (a server iOS does not trust): the check stays on, and the
        // previous load's file is cleared so it never vouches for another server.
        set = []
        MpvTlsOptions.apply(caFile: nil, record) { warnings.append($0) }
        expect(set, ["tls-verify=yes", "tls-ca-file="], "options without a CA file")

        // A refused option changes what mpv trusts; the app log is the only place that says so.
        warnings = []
        MpvTlsOptions.apply(caFile: "/tmp/x.pem", { _, _ in -5 }) { warnings.append($0) }
        expect(warnings.count, 2, "one warning per refused option")
        precondition(warnings[0].contains("tls-verify") && warnings[1].contains("tls-ca-file"), "warnings name the option")

        // A load sets the options for its own URL. A server saved as http behind a proxy
        // that redirects to https had mpv follow the redirect with the check on and no
        // CA file, and every stream failed: a stream that starts in clear http is not
        // checked, as before. https keeps the check and its server's CA file.
        var steps: [String] = []
        let caFile: (URL) -> String? = { url in
            steps.append("probe \(url.scheme ?? "")")
            return url.scheme == "https" ? "/tmp/mpv-ca/host_443.pem" : nil
        }
        let current: () -> Bool = { steps.append("current?"); return true }
        for (url, expected) in [
            ("http://media.example:8096/Videos/a/stream", ["tls-verify=no", "tls-ca-file="]),
            ("HTTP://media.example/Videos/a/stream", ["tls-verify=no", "tls-ca-file="]),
            ("https://media.example/Videos/a/stream", ["tls-verify=yes", "tls-ca-file=/tmp/mpv-ca/host_443.pem"]),
        ] {
            set = []
            let goesOn = MpvTlsOptions.prepareLoad(of: URL(string: url)!, caFile: caFile, isCurrent: current, record) { warnings.append($0) }
            expect(set, expected, "options for a load of \(url)")
            expect(goesOn, true, "a playing player loads \(url)")
        }

        // The first load from a server waits for a TLS handshake, up to its timeout. A
        // player stopped meanwhile still got the load, on a handle being torn down: it is
        // asked again after the probe, and a stopped player gets no option and no load.
        set = []
        steps = []
        let stopped = MpvTlsOptions.prepareLoad(of: URL(string: "https://media.example/a")!, caFile: caFile,
                                                isCurrent: { steps.append("current?"); return false }, record) { warnings.append($0) }
        expect(stopped, false, "a player stopped during the probe does not load")
        expect(set, [], "a player stopped during the probe gets no option")
        expect(steps, ["probe https", "current?"], "the player is asked after the probe, not before")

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

        let https = URL(string: "https://media.example/stream")!
        let http = URL(string: "http://media.example/stream")!
        let local = URL(fileURLWithPath: "/var/mobile/a.mkv")
        let extras = [URL(string: "https://subtitles.example/a.srt")!, URL(fileURLWithPath: "/var/mobile/a.srt")]
        expect(MpvTlsOptions.uniqueAnchors(from: [[root, intermediate], [], [intermediate, leaf, root]]),
               [root, intermediate, leaf], "unique anchors keep first encounter order across servers")
        let mediaKey = "media.example:443"
        let subtitlesKey = "subtitles.example:443"
        expect(MpvTlsOptions.combinedCacheKey(for: [mediaKey]), mediaKey, "one server keeps its key")
        expect(MpvTlsOptions.combinedCacheKey(for: [subtitlesKey, mediaKey, subtitlesKey]),
               "\(mediaKey)+\(subtitlesKey)", "multiple server keys are deduplicated and sorted")

        let bundle = "/tmp/mpv-ca/combined.pem"
        for url in [https, http, local] {
            for isCurrent in [true, false] {
                set = []
                steps = []
                let prepared = MpvTlsOptions.prepareLoad(
                    of: url,
                    extraURLs: extras,
                    caFile: { primary, receivedExtras in
                        expect(primary, url, "CA resolver receives the primary URL")
                        expect(receivedExtras, extras, "CA resolver receives the extra URLs")
                        steps.append("probe")
                        return bundle
                    },
                    isCurrent: { steps.append("current?"); return isCurrent },
                    record
                ) { warnings.append($0) }
                expect(prepared, isCurrent, "load readiness for \(url)")
                let options = ["tls-verify=\(url == http ? "no" : "yes")", "tls-ca-file=\(bundle)"]
                expect(set, isCurrent ? options : [], "options for \(url) with extra URLs")
                expect(steps, ["probe", "current?"], "the player is checked after resolving all URLs")
            }
        }

        for (component, message, matches) in [
            ("ffmpeg", "tls: The certificate failed verification.", true),
            ("FFMPEG", "tls: Certificate verify FAILED", true),
            ("demux", "tls: The certificate failed verification.", false),
            ("ffmpeg", "tls: The connection failed verification.", false),
            ("ffmpeg", "tls: No certificate was found.", false),
        ] {
            expect(MpvTlsOptions.isTlsVerificationError(component: component, text: message), matches, message)
        }

        for (url, cached, tlsError, retried, shouldRetry) in [
            (https, true, true, false, true),
            (https, false, true, false, false),
            (https, true, true, true, false),
            (https, true, false, false, false),
            (http, true, true, false, false),
            (local, true, true, false, false),
        ] {
            expect(MpvTlsOptions.shouldRetryAfterTlsFailure(url: url, usedCachedCaFile: cached,
                                                            sawTlsVerificationFailure: tlsError, alreadyRetried: retried),
                   shouldRetry, "TLS retry for \(url), cached=\(cached), TLS error=\(tlsError), retried=\(retried)")
        }

        print("MpvTlsOptionsTests passed")
        try testTrustAnchors()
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
        let subtitleURL = URL(string: "https://subtitles.example/a.srt")!
        let untrustedSubtitleURL = URL(string: "https://untrusted.example/a.srt")!
        let localVideo = URL(fileURLWithPath: "/var/mobile/a.mkv")
        let videoLeaf = Data([1]), sharedInter = Data([2]), videoCA = Data([3])
        let subLeaf = Data([4]), subCA = Data([5]), newCA = Data([6])
        var responses = [subtitleURL: [subLeaf, subCA]]
        var probes: [URL] = []
        var warnings: [String] = []
        let cache = MpvTrustAnchors(cacheDirectory: directory, probe: { url in
            probes.append(url)
            return responses[url]
        }, log: { message, type in
            if type == "Warn" { warnings.append(message) }
        })

        let unavailable = MpvTlsOptions.CaFileResolution(path: nil, fromCache: false)
        expect(cache.caFile(for: videoURL, extraURLs: [subtitleURL]), unavailable, "untrusted video with trusted subtitles")
        expect(probes, [videoURL], "an untrusted video stops resolution before any subtitle probe")
        expect(try fileManager.contentsOfDirectory(atPath: directory.path), [], "untrusted video leaves no CA file")

        responses[videoURL] = [videoLeaf, sharedInter, videoCA]
        responses[subtitleURL] = [subLeaf, sharedInter, subCA]
        probes.removeAll()
        let combined = cache.caFile(for: videoURL, extraURLs: [subtitleURL])
        try expectPEM(combined.path, [sharedInter, videoCA, subCA], "video and subtitle anchors are deduplicated")
        expect(combined.fromCache, false, "combined bundle from fresh probes")
        expect(probes, [videoURL, subtitleURL], "both HTTPS hosts are probed in order")
        let combinedPath = combined.path!
        expect(URL(fileURLWithPath: combinedPath).deletingLastPathComponent().path, directory.path,
               "the PEM is written inside the injected cache directory")
        probes.removeAll()
        let cached = MpvTlsOptions.CaFileResolution(path: combinedPath, fromCache: true)
        expect(cache.caFile(for: videoURL, extraURLs: [subtitleURL]), cached, "the same combined bundle is reused")
        expect(probes, [], "cached bundle needs no probes")

        warnings.removeAll()
        let videoOnly = cache.caFile(for: videoURL, extraURLs: [untrustedSubtitleURL])
        try expectPEM(videoOnly.path, [sharedInter, videoCA], "trusted video keeps its CA file when subtitle trust fails")
        expect(warnings.count, 1, "one warning for an untrusted subtitle")
        expect(warnings.first?.contains("subtitle server"), true, "the warning identifies the subtitle server")
        let subtitleOnly = cache.caFile(for: localVideo, extraURLs: [subtitleURL])
        try expectPEM(subtitleOnly.path, [sharedInter, subCA], "local video uses the trusted subtitle anchors")
        expect(cache.caFile(for: localVideo, extraURLs: [untrustedSubtitleURL]), unavailable,
               "local video with only an untrusted subtitle needs no CA file")

        probes.removeAll()
        try fileManager.removeItem(atPath: combinedPath)
        expect(cache.caFile(for: videoURL, extraURLs: [subtitleURL]), cached, "an evicted PEM is rebuilt from cached anchors")
        try expectPEM(combinedPath, [sharedInter, videoCA, subCA], "the rebuilt PEM has identical contents")
        expect(probes, [], "rebuilding an evicted PEM needs no probes")

        cache.invalidate(for: [videoURL])
        responses[videoURL] = [videoLeaf, newCA]
        let rotated = cache.caFile(for: videoURL, extraURLs: [])
        try expectPEM(rotated.path, [newCA], "invalidating the video server picks up its rotated CA")
        expect(rotated.fromCache, false, "rotated CA comes from a fresh probe")
        expect(probes, [videoURL], "only the invalidated server is re-probed")

        // Both servers now have cached anchors. A stale combined entry would reuse the old PEM.
        expect(cache.caFile(for: videoURL, extraURLs: [subtitleURL]), cached, "rebuild the invalidated combined bundle")
        try expectPEM(combinedPath, [newCA, sharedInter, subCA], "the combined bundle uses the rotated video CA")
        expect(probes, [videoURL], "the subtitle anchors survive video invalidation")

        let finished = DispatchSemaphore(value: 0)
        let concurrentDirectory = directory.appendingPathComponent("concurrent", isDirectory: true)
        DispatchQueue.global().async {
            defer { finished.signal() }
            do {
                try testInvalidationDuringProbe(in: concurrentDirectory)
            } catch {
                preconditionFailure("invalidation during subtitle probe: \(error)")
            }
        }
        expect(finished.wait(timeout: .now() + 10), .success, "invalidation during a probe must not deadlock")
    }

    static func testInvalidationDuringProbe(in directory: URL) throws {
        let fileManager = FileManager.default
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        let videoURL = URL(string: "https://media.example/stream")!
        let subtitleURL = URL(string: "https://subtitles.example/a.srt")!
        let videoLeaf = Data([1]), oldCA = Data([2]), newCA = Data([3])
        let subtitleLeaf = Data([4]), subtitleCA = Data([5])
        var videoCA = oldCA
        var probes: [URL] = []
        weak var liveCache: MpvTrustAnchors?
        let cache = MpvTrustAnchors(cacheDirectory: directory, probe: { url in
            probes.append(url)
            if url == subtitleURL {
                liveCache!.invalidate(for: [videoURL])
                videoCA = newCA
                return [subtitleLeaf, subtitleCA]
            }
            if videoCA == newCA {
                expect(try? fileManager.contentsOfDirectory(atPath: directory.path), [],
                       "no PEM is published before refreshing the invalidated CA")
            }
            return [videoLeaf, videoCA]
        }, log: { _, _ in })
        liveCache = cache

        let combined = cache.caFile(for: videoURL, extraURLs: [subtitleURL])
        expect(probes, [videoURL, subtitleURL, videoURL], "the primary is resolved again after invalidation")
        expect(combined.fromCache, false, "the retried resolution uses the freshly probed primary CA")
        try expectPEM(combined.path, [newCA, subtitleCA], "the invalidated primary CA is never published")
    }
}
