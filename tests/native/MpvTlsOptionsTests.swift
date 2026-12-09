import Foundation

@main
enum MpvTlsOptionsTests {
    static func expect<T: Equatable>(_ actual: T, _ expected: T, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() {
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

        print("MpvTlsOptionsTests passed")
    }
}
