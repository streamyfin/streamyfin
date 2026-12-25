import Foundation

@main
enum DownloadRequestTests {
    static let address = "https://jellyfin.example/Items/1/Download?ApiKey=abc123&static=true"

    static func request(
        _ url: String = address, headers: [String: String]? = nil, allowMetered: Bool = true
    ) -> URLRequest {
        DownloadRequest.make(url: url, headers: headers, allowMetered: allowMetered)!
    }

    static func authorization(_ url: String, headers: [String: String]? = nil) -> String? {
        request(url, headers: headers).value(forHTTPHeaderField: "Authorization")
    }

    static func main() {
        // The token of the address, in a header: what keeps a proxy from caching the file.
        precondition(authorization(address) == "MediaBrowser Token=\"abc123\"")
        precondition(authorization("https://a.example/v.mp4?x=1&api_key=k") == "MediaBrowser Token=\"k\"")
        precondition(authorization("https://a.example/v.mp4?APIKEY=k") == "MediaBrowser Token=\"k\"")
        precondition(authorization("https://a.example/v.mp4?ApiKey=a%2Bb") == "MediaBrowser Token=\"a+b\"")

        // Nothing to say, or nothing that can be said in a header.
        precondition(authorization("https://a.example/v.mp4") == nil)
        precondition(authorization("https://a.example/v.mp4?ApiKey=") == nil)
        precondition(authorization("https://a.example/v.mp4?ApiKey=a%22b") == nil)
        precondition(authorization("https://a.example/v.mp4?ApiKey=a%0D%0AX-Other:%20b") == nil)

        // The app's own header wins, whatever its case.
        precondition(authorization(address, headers: ["authorization": "Full"]) == "Full")
        precondition(authorization(address, headers: ["X-Proxy": "s"]) == "MediaBrowser Token=\"abc123\"")
        precondition(request(headers: ["X-Proxy": "s"]).value(forHTTPHeaderField: "X-Proxy") == "s")

        // The network the user allowed. A shared connection counts as mobile data.
        precondition(request().allowsCellularAccess && request().allowsExpensiveNetworkAccess)
        let wifiOnly = request(allowMetered: false)
        precondition(!wifiOnly.allowsCellularAccess && !wifiOnly.allowsExpensiveNetworkAccess)

        precondition(request().url?.absoluteString == address)
        precondition(DownloadRequest.make(url: "", headers: nil, allowMetered: true) == nil)

        // Only a header of the user's own has to come from the app again.
        precondition(!DownloadRequest.needsAppHeaders(nil))
        precondition(!DownloadRequest.needsAppHeaders([:]))
        precondition(!DownloadRequest.needsAppHeaders(["AUTHORIZATION": "Full"]))
        precondition(DownloadRequest.needsAppHeaders(["Authorization": "Full", "X-Proxy": "s"]))

        // What a paused transfer resumes with is the request it had: only the same will do.
        let proxy = request(headers: ["X-Proxy": "s"])
        precondition(DownloadRequest.isSame(proxy, as: request(headers: ["x-proxy": "s"])))
        precondition(DownloadRequest.isSame(
            request(headers: ["Authorization": "Full"]), as: request(headers: nil)))
        for other in [
            request("https://other.example/Items/1/Download?ApiKey=abc123&static=true",
                    headers: ["X-Proxy": "s"]),
            request(headers: ["X-Proxy": "t"]), request(),
            request(headers: ["X-Proxy": "s", "X-Other": "o"]),
            request(headers: ["X-Proxy": "s"], allowMetered: false),
        ] {
            precondition(!DownloadRequest.isSame(proxy, as: other))
            precondition(!DownloadRequest.isSame(other, as: proxy))
        }
        print("DownloadRequest checks passed")
    }
}
