import Foundation

/// The rules for the subtitles the video player downloads before it hands them to mpv.
@main
enum ExternalSubtitlesTests {
    static func expect<T: Equatable>(_ actual: T, _ expected: T, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() {
        let https = URL(string: "https://media.example/stream")!
        let http = URL(string: "http://media.example/stream")!
        let local = URL(fileURLWithPath: "/var/mobile/a.mkv")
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
            expect(ExternalSubtitles.sameOrigin(first, second), same, "origin comparison for \(first) and \(second)")
        }

        for (flag, expectedGeneration, result): (String, UInt?, String) in [
            ("select", 2, "select"),
            ("select", 1, "auto"),
            ("select", nil, "select"),
            ("auto", 1, "auto"),
            ("cached", 1, "cached"),
        ] {
            expect(ExternalSubtitles.subtitleAddFlag(flag, expectedGeneration: expectedGeneration, currentGeneration: 2),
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
            expect(ExternalSubtitles.subtitleFilename(for: url), filename, "subtitle filename for \(path)")
        }

        print("ExternalSubtitlesTests passed")
    }
}
