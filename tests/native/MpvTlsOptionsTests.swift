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

        // No CA file (http, or a server iOS does not trust): the check stays on, and the
        // previous load's file is cleared so it never vouches for another server.
        set = []
        MpvTlsOptions.apply(caFile: nil, record) { warnings.append($0) }
        expect(set, ["tls-verify=yes", "tls-ca-file="], "options without a CA file")

        // A refused option changes what mpv trusts; the app log is the only place that says so.
        warnings = []
        MpvTlsOptions.apply(caFile: "/tmp/x.pem", { _, _ in -5 }) { warnings.append($0) }
        expect(warnings.count, 2, "one warning per refused option")
        precondition(warnings[0].contains("tls-verify") && warnings[1].contains("tls-ca-file"), "warnings name the option")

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
