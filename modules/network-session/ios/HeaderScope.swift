import Foundation

/// Which addresses may receive the headers meant for a server: the same host and port, a scheme's default port counting
/// as none, and never over http once the server is on https. Twin: HeaderScope.kt.
public enum HeaderScope {
  public static func covers(server: URL, target: URL) -> Bool {
    guard let from = origin(of: server), let to = origin(of: target) else { return false }
    return to.host == from.host && to.port == from.port && (to.isHttps || !from.isHttps)
  }

  private static func origin(of url: URL) -> (host: String, port: Int?, isHttps: Bool)? {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
          let host = url.host?.lowercased(), !host.isEmpty else { return nil }
    let isHttps = scheme == "https"
    return (host, url.port == (isHttps ? 443 : 80) ? nil : url.port, isHttps)
  }
}
