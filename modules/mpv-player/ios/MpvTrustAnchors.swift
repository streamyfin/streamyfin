import CryptoKit
import Foundation
import Security
#if canImport(UIKit)
import UIKit
#endif

/// The CAs iOS trusts for a stream's server, written as a PEM file for mpv's
/// tls-ca-file. Mirror of `MpvTrustAnchors` on Android.
///
/// iOS cannot list its trust store, so the server is asked: one TLS handshake,
/// evaluated by iOS against the system CAs and the ones the user trusts through a
/// profile, as the app's own requests are, and cancelled before any request is
/// sent. The trusted anchors are cached per server and written to a PEM file
/// shared by loads from the same server.
final class MpvTrustAnchors {
    static let shared: MpvTrustAnchors = {
        let cache = MpvTrustAnchors()
        #if canImport(UIKit)
        _ = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil
        ) { _ in
            cache.invalidateAll()
        }
        #endif
        return cache
    }()

    private static let handshakeTimeout: TimeInterval = 10
    private let cacheDirectory: URL
    private let probe: (URL) -> [Data]?
    private let log: (String, String) -> Void
    private let lock = NSLock()
    private var anchorsByKey: [String: [Data]] = [:]
    private var globalRevision: UInt64 = 0
    /// How many times an answer changed what is known of each server, a refusal included, so that an older
    /// handshake cannot bring back CAs iOS has refused or replaced since.
    private var revisionsByKey: [String: UInt64] = [:]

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

    /// The CA file for `url`'s server. A missing path for HTTPS means iOS could
    /// not establish trust. The first call for a server can block for a handshake.
    func caFile(for url: URL) -> MpvTlsOptions.CaFileResolution {
        resolve(for: url, askingAgain: false)
    }

    /// `askingAgain` asks the server whatever is cached, and replaces that only with an answer.
    private func resolve(for url: URL, askingAgain: Bool) -> MpvTlsOptions.CaFileResolution {
        guard let key = MpvTlsOptions.serverKey(for: url) else { return .unavailable }
        let started = Date()

        // If trust changes during a handshake, discard its result and try once more.
        for _ in 0..<2 {
            // What is cached is read and used under one lock: a refusal cannot come in between.
            let (cached, startGlobal, startRevision) = lock.withLock {
                (askingAgain ? nil : anchorsByKey[key].map {
                    resolveFile(for: key, anchors: $0, fromCache: true, started: started)
                }, globalRevision, revisionsByKey[key, default: 0])
            }
            if let cached { return cached }
            let anchors = self.probe(url).map(MpvTlsOptions.anchors(ofChain:))
            let resolution: MpvTlsOptions.CaFileResolution? = lock.withLock {
                guard globalRevision == startGlobal else { return nil }

                // It answered, and iOS refuses its certificate: what iOS trusted before no longer stands, not even
                // what another check cached during this handshake.
                if let anchors, anchors.isEmpty {
                    anchorsByKey.removeValue(forKey: key)
                    revisionsByKey[key, default: 0] &+= 1
                }
                let current = anchorsByKey[key]
                if !askingAgain, let current {
                    return resolveFile(for: key, anchors: current, fromCache: true, started: started)
                }
                guard let anchors, !anchors.isEmpty else {
                    log(current != nil
                        ? "The stream's server did not answer: keeping the CAs it had"
                        : "iOS does not trust the stream's server, or could not reach it: mpv will not open it", "Warn")
                    return .unavailable
                }
                if anchors != current {
                    guard revisionsByKey[key, default: 0] == startRevision else { return nil }
                    revisionsByKey[key, default: 0] &+= 1
                }
                return resolveFile(for: key, anchors: anchors, fromCache: false, started: started)
            }
            if let resolution { return resolution }
        }
        return .unavailable
    }

    private func pemURL(for key: String, anchors: [Data]) -> URL {
        let prefix = String(key.prefix(55).map { character in
            character.isASCII && (character.isLetter || character.isNumber || character == "." || character == "-")
                ? character : "_"
        })
        // The anchors go into the name so a rotated CA gets a fresh immutable
        // file instead of rewriting one an in-flight load may still read.
        var hasher = SHA256()
        hasher.update(data: Data(key.utf8))
        hasher.update(data: [0])
        for anchor in anchors {
            hasher.update(data: anchor)
            hasher.update(data: [0])
        }
        let hash = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return cacheDirectory.appendingPathComponent("\(prefix)-\(hash).pem")
    }

    // Called with `lock` held so invalidation cannot race publication of the PEM.
    private func resolveFile(
        for key: String, anchors: [Data], fromCache: Bool, started: Date
    ) -> MpvTlsOptions.CaFileResolution {
        let file = pemURL(for: key, anchors: anchors)
        if fromCache, FileManager.default.fileExists(atPath: file.path) {
            return MpvTlsOptions.CaFileResolution(path: file.path, fromCache: true, anchors: anchors)
        }
        do {
            try FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
            let pem = MpvTlsOptions.pem(of: anchors)
            try Data(pem.utf8).write(to: file, options: .atomic)
            anchorsByKey[key] = anchors
            let elapsed = Int(Date().timeIntervalSince(started) * 1000)
            log("CA file for mpv ready in \(elapsed) ms", "Info")
            return MpvTlsOptions.CaFileResolution(path: file.path, fromCache: fromCache, anchors: anchors)
        } catch {
            log("No CA file for mpv (\(error.localizedDescription)), https streams will not open", "Warn")
            return .unavailable
        }
    }

    func invalidateAll() {
        lock.withLock {
            globalRevision &+= 1
            anchorsByKey.removeAll()
        }
    }

    /// The CA file to try again with when the server's CAs are no longer `previousAnchors`. A server that cannot be
    /// reached keeps the ones it had: a network drop fails a load just as a changed certificate does. One whose
    /// certificate iOS now refuses loses them.
    func refreshIfChanged(for url: URL, previousAnchors: [Data]) -> MpvTlsOptions.CaFileResolution? {
        let fresh = resolve(for: url, askingAgain: true)
        guard fresh.path != nil, !fresh.anchors.isEmpty, fresh.anchors != previousAnchors else { return nil }
        return fresh
    }

    /// The same, without holding the caller for the handshake: `completion` runs on `queue`.
    func refreshIfChanged(
        for url: URL, previousAnchors: [Data], on queue: DispatchQueue,
        completion: @escaping (MpvTlsOptions.CaFileResolution?) -> Void
    ) {
        DispatchQueue.global(qos: .userInitiated).async {
            let fresh = self.refreshIfChanged(for: url, previousAnchors: previousAnchors)
            queue.async { completion(fresh) }
        }
    }

    /// The chain iOS built and trusted for `url`'s server, server certificate first,
    /// in DER; empty when iOS refuses its certificate, nil when the handshake did not finish.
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

/// Keeps the chain of a server iOS trusts, an empty one for a server it refuses, then cancels the connection.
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
           let trust = challenge.protectionSpace.serverTrust {
            let trusted = SecTrustEvaluateWithError(trust, nil)
            let certificates = trusted ? SecTrustCopyCertificateChain(trust) as? [SecCertificate] : []
            let der = certificates?.map { SecCertificateCopyData($0) as Data }
            lock.withLock { captured = der }
        }
        // The handshake is all that is needed: no request reaches the server.
        completionHandler(.cancelAuthenticationChallenge, nil)
    }
}
