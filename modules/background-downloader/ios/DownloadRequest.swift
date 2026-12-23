import Foundation

/// The request of a download, built the same way with the app there or relaunched by iOS.
enum DownloadRequest {
  private static let authorizationHeader = "Authorization"
  private static let tokenParameters: Set<String> = ["apikey", "api_key"]
  private static let timeout: TimeInterval = 300

  /// - Parameter headers: what the app sent, or nil when it is not there to send them.
  static func make(url: String, headers: [String: String]?, allowMetered: Bool) -> URLRequest? {
    guard let url = URL(string: url) else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.timeoutInterval = timeout
    // A phone that shares its connection is a metered network too, on Wi-Fi as it may be.
    request.allowsCellularAccess = allowMetered
    request.allowsExpensiveNetworkAccess = allowMetered
    // A proxy in front of the server, Cloudflare for one, may put a `.mp4` through its cache and
    // cut it there. It leaves alone a request that carries this header.
    if let token = token(in: url) {
      request.setValue("MediaBrowser Token=\"\(token)\"", forHTTPHeaderField: authorizationHeader)
    }
    headers?.forEach { request.setValue($1, forHTTPHeaderField: $0) }
    return request
  }

  /// Whether a request needs headers only the app can give: the user's own, for a server behind
  /// an access gateway. They are credentials and are not kept with the queue. `Authorization` is
  /// not one of them (utils/customHeaders/normalize.ts reserves the name) and is made again here.
  static func needsAppHeaders(_ headers: [String: String]?) -> Bool {
    headers?.keys.contains { $0.caseInsensitiveCompare(authorizationHeader) != .orderedSame }
      ?? false
  }

  private static func token(in url: URL) -> String? {
    let parameters = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    let token = parameters.first { tokenParameters.contains($0.name.lowercased()) }?.value
    guard let token, !token.isEmpty,
      token.unicodeScalars.allSatisfy({ $0.isASCII && $0.value > 0x20 && $0.value != 0x7F && $0 != "\"" })
    else { return nil }
    return token
  }
}
