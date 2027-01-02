import Foundation

/// The rules for the subtitles the app downloads itself before it hands them to mpv.
enum ExternalSubtitles {
    private static func origin(for url: URL) -> (scheme: String, host: String, port: Int)? {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(), !host.isEmpty
        else { return nil }
        let defaultPort: Int
        switch scheme {
        case "https": defaultPort = 443
        case "http": defaultPort = 80
        default: return nil
        }
        return (scheme, host, url.port ?? defaultPort)
    }

    static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        guard let originA = origin(for: a), let originB = origin(for: b) else { return false }
        return originA == originB
    }

    static func subtitleAddFlag(_ flag: String, expectedGeneration: UInt?, currentGeneration: UInt) -> String {
        if flag == "select", let expectedGeneration, expectedGeneration != currentGeneration { return "auto" }
        return flag
    }

    static func subtitleFilename(for url: URL) -> String {
        let unsafe = CharacterSet(charactersIn: "/\\\0").union(.newlines)
        let name = url.lastPathComponent.components(separatedBy: unsafe).joined()
        let ext = url.pathExtension
        if !name.isEmpty, name != ".", name != "..", name != "." + ext {
            return name
        }
        guard !ext.isEmpty, ext.rangeOfCharacter(from: unsafe) == nil else { return "subtitle" }
        return "subtitle." + ext
    }
}
