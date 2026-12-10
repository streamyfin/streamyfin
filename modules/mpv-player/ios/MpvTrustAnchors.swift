import CryptoKit
import Foundation
import Security

/// The CAs iOS trusts for a stream's server, written as a PEM file for mpv's
/// tls-ca-file. Mirror of `MpvTrustAnchors` on Android.
///
/// iOS cannot list its trust store, so the server is asked: one TLS handshake,
/// evaluated by iOS against the system CAs and the ones the user trusts through a
/// profile, as the app's own requests are, and cancelled before any request is
/// sent. The trusted anchors are cached per server and written to a PEM file
/// shared by loads with the same set of trusted servers.
final class MpvTrustAnchors {
    static let shared = MpvTrustAnchors()

    private static let handshakeTimeout: TimeInterval = 10
    private let cacheDirectory: URL
    private let probe: (URL) -> [Data]?
    private let log: (String, String) -> Void
    private let lock = NSLock()
    private var anchorsByKey: [String: [Data]] = [:]
    private var files: [String: String] = [:]
    private var fileServerKeys: [String: Set<String>] = [:]

    init(
        cacheDirectory: URL? = nil,
        probe: @escaping (URL) -> [Data]? = MpvTrustAnchors.evaluatedChain(of:),
        log: @escaping (String, String) -> Void = { Logger.shared.log($0, type: $1) }
    ) {
        self.cacheDirectory = cacheDirectory ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("mpv-ca", isDirectory: true)
        self.probe = probe
        self.log = log
    }

    /// The CA file for `url`'s server; nil when `url` is not https, or when iOS does
    /// not trust the server or cannot reach it, and mpv then refuses the stream.
    /// Blocks for one handshake the first time a server is seen: never on main.
    func caFile(for url: URL) -> String? {
        caFile(for: url, extraURLs: []).path
    }

    func caFile(for url: URL, extraURLs: [URL] = []) -> MpvTlsOptions.CaFileResolution {
        let primaryKey = MpvTlsOptions.serverKey(for: url)
        var seenKeys = Set([primaryKey].compactMap { $0 })
        let extraPairs = extraURLs.compactMap { extraURL -> (String, URL)? in
            guard let key = MpvTlsOptions.serverKey(for: extraURL), seenKeys.insert(key).inserted else { return nil }
            return (key, extraURL)
        }
        let unavailable = MpvTlsOptions.CaFileResolution(path: nil, fromCache: false)
        guard primaryKey != nil || !extraPairs.isEmpty else { return unavailable }
        let started = Date()

        func resolveFile() -> MpvTlsOptions.CaFileResolution? {
            var trustedKeys: [String] = []
            var anchorGroups: [[Data]] = []
            var allAnchorsCached = true

            func resolveAnchors(key: String, url: URL) -> Bool {
                let anchors: [Data]
                if let cached = lock.withLock({ anchorsByKey[key] }) {
                    anchors = cached
                } else {
                    guard let chain = self.probe(url) else { return false }
                    let probed = MpvTlsOptions.anchors(ofChain: chain)
                    anchors = lock.withLock {
                        if let cached = anchorsByKey[key] { return cached }
                        anchorsByKey[key] = probed
                        allAnchorsCached = false
                        return probed
                    }
                }
                trustedKeys.append(key)
                anchorGroups.append(anchors)
                return true
            }

            // An HTTPS video's server must pass iOS trust before subtitle anchors can be used.
            if let primaryKey, !resolveAnchors(key: primaryKey, url: url) {
                self.log("iOS does not trust the stream's server, or could not reach it: mpv will not open it", "Warn")
                return unavailable
            }
            for (key, extraURL) in extraPairs {
                if !resolveAnchors(key: key, url: extraURL) {
                    self.log("iOS does not trust an external subtitle server, or could not reach it", "Warn")
                }
            }
            guard !trustedKeys.isEmpty else { return unavailable }

            return lock.withLock {
                // An invalidation during another server's probe must not republish stale anchors.
                guard zip(trustedKeys, anchorGroups).allSatisfy({ key, anchors in anchorsByKey[key] == anchors }) else { return nil }
                let cacheKey = MpvTlsOptions.combinedCacheKey(for: trustedKeys)
                let fileManager = FileManager.default
                if allAnchorsCached, let known = files[cacheKey] {
                    if fileManager.fileExists(atPath: known) {
                        return MpvTlsOptions.CaFileResolution(path: known, fromCache: true)
                    }
                    files.removeValue(forKey: cacheKey)
                    fileServerKeys.removeValue(forKey: cacheKey)
                }

                do {
                    try fileManager.createDirectory(at: self.cacheDirectory, withIntermediateDirectories: true)
                    let prefix = String(cacheKey.prefix(55).map { character in
                        character.isASCII && (character.isLetter || character.isNumber || character == "." || character == "-")
                            ? character : "_"
                    })
                    let hash = SHA256.hash(data: Data(cacheKey.utf8)).map { String(format: "%02x", $0) }.joined()
                    let file = self.cacheDirectory.appendingPathComponent("\(prefix)-\(hash).pem")
                    let pem = MpvTlsOptions.pem(of: MpvTlsOptions.uniqueAnchors(from: anchorGroups))
                    try Data(pem.utf8).write(to: file, options: .atomic)
                    files[cacheKey] = file.path
                    fileServerKeys[cacheKey] = Set(trustedKeys)
                    let elapsed = Int(Date().timeIntervalSince(started) * 1000)
                    self.log("CA file for mpv ready in \(elapsed) ms", "Info")
                    return MpvTlsOptions.CaFileResolution(path: file.path, fromCache: allAnchorsCached)
                } catch {
                    self.log("No CA file for mpv (\(error.localizedDescription)), https streams will not open", "Warn")
                    return unavailable
                }
            }
        }

        while true {
            if let resolution = resolveFile() { return resolution }
        }
    }

    func invalidate(for urls: [URL]) {
        let keys = Set(urls.compactMap { MpvTlsOptions.serverKey(for: $0) })
        lock.withLock {
            for key in keys {
                anchorsByKey.removeValue(forKey: key)
            }
            for (cacheKey, serverKeys) in fileServerKeys where !serverKeys.isDisjoint(with: keys) {
                files.removeValue(forKey: cacheKey)
                fileServerKeys.removeValue(forKey: cacheKey)
            }
        }
    }

    /// The chain iOS built and trusted for `url`'s server, server certificate first,
    /// in DER; nil when iOS does not trust it or the handshake did not finish.
    static func evaluatedChain(of url: URL) -> [Data]? {
        // Scheme, host and port only: the path and query may carry the token.
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        components.user = nil
        components.password = nil
        components.path = "/"
        components.query = nil
        components.fragment = nil
        guard let probe = components.url else { return nil }

        let capture = ChainCapture()
        let session = URLSession(configuration: .ephemeral, delegate: capture, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let done = DispatchSemaphore(value: 0)
        var request = URLRequest(url: probe, timeoutInterval: handshakeTimeout)
        request.httpMethod = "HEAD"
        session.dataTask(with: request) { _, _, _ in done.signal() }.resume()
        _ = done.wait(timeout: .now() + handshakeTimeout + 1)
        return capture.chain
    }
}

/// Keeps the chain of a server iOS trusts, then cancels the connection.
private final class ChainCapture: NSObject, URLSessionDelegate {
    private let lock = NSLock()
    private var captured: [Data]?

    var chain: [Data]? { lock.withLock { captured } }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
           let trust = challenge.protectionSpace.serverTrust,
           SecTrustEvaluateWithError(trust, nil),
           let certificates = SecTrustCopyCertificateChain(trust) as? [SecCertificate] {
            let der = certificates.map { SecCertificateCopyData($0) as Data }
            lock.withLock { captured = der }
        }
        // The handshake is all that is needed: no request reaches the server.
        completionHandler(.cancelAuthenticationChallenge, nil)
    }
}
