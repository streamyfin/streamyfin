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
    static func apply(caFile: String?, _ setOption: (String, String) -> Int32, warn: (String) -> Void) {
        for (name, value) in [("tls-verify", "yes"), ("tls-ca-file", caFile ?? "")] {
            let result = setOption(name, value)
            if result < 0 {
                warn("mpv refused \(name)=\(value) (error \(result)), https streams may not open")
            }
        }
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
