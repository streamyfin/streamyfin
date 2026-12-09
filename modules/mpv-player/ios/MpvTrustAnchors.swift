import Foundation
import Security

/// The CAs iOS trusts for a stream's server, written as a PEM file for mpv's
/// tls-ca-file. Mirror of `MpvTrustAnchors` on Android.
///
/// iOS cannot list its trust store, so the server is asked: one TLS handshake,
/// evaluated by iOS against the system CAs and the ones the user trusts through a
/// profile, as the app's own requests are, and cancelled before any request is
/// sent. The CAs the chain ends on go to one file per server, kept for the life of
/// the process.
final class MpvTrustAnchors {
    static let shared = MpvTrustAnchors()

    private static let handshakeTimeout: TimeInterval = 10
    private let lock = NSLock()
    private var files: [String: String] = [:]

    /// The CA file for `url`'s server; nil when `url` is not https, or when iOS does
    /// not trust the server or cannot reach it, and mpv then refuses the stream.
    /// Blocks for one handshake the first time a server is seen: never on main.
    func caFile(for url: URL) -> String? {
        guard let key = MpvTlsOptions.serverKey(for: url) else { return nil }
        if let known = lock.withLock({ files[key] }) { return known }

        let started = Date()
        guard let chain = Self.evaluatedChain(of: url) else {
            Logger.shared.log("iOS does not trust the stream's server, or could not reach it: mpv will not open it", type: "Warn")
            return nil
        }
        do {
            let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("mpv-ca", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let name = String(key.map { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" ? $0 : "_" })
            let file = dir.appendingPathComponent("\(name).pem")
            let pem = MpvTlsOptions.pem(of: MpvTlsOptions.anchors(ofChain: chain))
            try Data(pem.utf8).write(to: file, options: .atomic)
            lock.withLock { files[key] = file.path }
            let elapsed = Int(Date().timeIntervalSince(started) * 1000)
            Logger.shared.log("CA file for mpv ready in \(elapsed) ms", type: "Info")
            return file.path
        } catch {
            Logger.shared.log("No CA file for mpv (\(error.localizedDescription)), https streams will not open", type: "Warn")
            return nil
        }
    }

    /// The chain iOS built and trusted for `url`'s server, server certificate first,
    /// in DER; nil when iOS does not trust it or the handshake did not finish.
    private static func evaluatedChain(of url: URL) -> [Data]? {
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
