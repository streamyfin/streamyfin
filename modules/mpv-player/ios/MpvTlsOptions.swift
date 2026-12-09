import Foundation

/// Has mpv check https certificates, against the CAs iOS trusts for the stream's
/// server (see `MpvTrustAnchors`). Mirror of `applyMpvTlsOptions` on Android.
///
/// mpv reaches https through FFmpeg on GnuTLS, which has no CA store on iOS: left
/// at its default, mpv opened any certificate without a check. With the check on
/// and no CA file, https streams fail, as the app's own requests do with a server
/// iOS does not trust.
enum MpvTlsOptions {
    /// Sets the check and the CA file before a load. A nil file clears the one of
    /// the previous load, so it never vouches for another server.
    static func apply(
        caFile: String?,
        verify: Bool = true,
        _ setOption: (String, String) -> Int32,
        warn: (String) -> Void
    ) {
        for (name, value) in [("tls-verify", verify ? "yes" : "no"), ("tls-ca-file", caFile ?? "")] {
            let result = setOption(name, value)
            if result < 0 {
                warn("mpv refused \(name)=\(value) (error \(result)), https streams may not open")
            }
        }
    }

    /// Sets the options for a load of `url`; false when the load must not go on.
    ///
    /// `caFile` can block for a TLS handshake, up to its timeout, and the player can be
    /// stopped meanwhile: `isCurrent` is asked after it, and a stopped player gets no
    /// option and no load. A stream that starts in clear http is not checked: anyone
    /// who can answer that request can already serve any stream, and a server saved as
    /// http behind a proxy redirecting to https would otherwise fail with no CA file.
    static func prepareLoad(
        of url: URL,
        caFile: (URL) -> String?,
        isCurrent: () -> Bool,
        _ setOption: (String, String) -> Int32,
        warn: (String) -> Void
    ) -> Bool {
        let file = caFile(url)
        guard isCurrent() else { return false }
        apply(caFile: file, verify: url.scheme?.lowercased() != "http", setOption, warn: warn)
        return true
    }

    /// `host:port` of the server whose certificate mpv checks for `url`; nil when
    /// `url` is not https.
    static func serverKey(for url: URL) -> String? {
        guard url.scheme?.lowercased() == "https", let host = url.host, !host.isEmpty else { return nil }
        return "\(host):\(url.port ?? 443)"
    }

    /// The certificates mpv trusts from a chain iOS evaluated: all above the
    /// server's own, or the server's own when it is the whole chain (a self-signed
    /// certificate the user trusts through a profile).
    static func anchors(ofChain chain: [Data]) -> [Data] {
        chain.count > 1 ? Array(chain.dropFirst()) : chain
    }

    /// DER certificates as PEM, the format of mpv's tls-ca-file.
    static func pem(of certificates: [Data]) -> String {
        certificates.map { der in
            let base64 = der.base64EncodedString(options: [.lineLength64Characters, .endLineWithLineFeed])
            return "-----BEGIN CERTIFICATE-----\n\(base64)\n-----END CERTIFICATE-----\n"
        }.joined()
    }
}
