import Foundation
import MediaPlayer
import Network
import UIKit

/// A header the user set for their server does not follow a redirect to another address, for each client below.
/// Runs against local servers, because what a redirect carries is URLSession's decision, not the app's.
/// Twins: HeaderScopeTest.kt and RedirectHeadersTest.kt.
@main
enum RedirectHeadersTests {
  static var failures: [String] = []
  static var cases = 0
  static let secret = [
    "X-Gateway": "secret", "Authorization": "token", "Accept": "image/png", "Accept-Encoding": "identity",
  ]

  static func check(_ passed: Bool, _ label: String) {
    cases += 1
    if !passed { failures.append(label) }
  }

  static func covers(_ server: String, _ target: String) -> Bool {
    HeaderScope.covers(server: URL(string: server)!, target: URL(string: target)!)
  }

  static func rule() {
    check(covers("http://jf.example:8096/a", "http://JF.example:8096/b"), "the same host and port")
    check(covers("https://jf.example/a", "https://jf.example:443/b"), "a default port counts as none")
    check(covers("http://jf_box:8096/a", "http://jf_box:8096/b"), "a Docker service or a LAN name")
    check(covers("http://[::1]:8096/a", "http://[::1]:8096/b"), "an IPv6 address")
    check(covers("http://jf.example/a", "https://jf.example/a"), "http to https")
    check(covers("http://jf.example:8096/a", "https://jf.example:8096/a"), "http to https on the same port")
    check(!covers("https://jf.example/a", "http://jf.example/a"), "not https to http")
    check(!covers("https://jf.example/a", "https://login.example/a"), "not another host")
    check(!covers("https://jf.example/a", "https://www.jf.example/a"), "not a subdomain")
    check(!covers("http://jf.example:8096/a", "http://jf.example:8920/a"), "not another port")
    check(!covers("http://jf.example:8096/a", "https://jf.example/a"), "not https on another port")
    check(!covers("https://jf.example/a", "file:///a"), "not a file")
    check(!covers("jf.example/a", "https://jf.example/a"), "not from what is no address")
  }

  /// The three redirects of each client: to another port, to another name, and within the server.
  static func redirects(_ client: String, _ load: (URL, [String: String]) async -> Void) async throws {
    let server = try await RedirectServer(), other = try await RedirectServer()
    defer { server.stop(); other.stop() }
    let name = client.filter { $0.isLetter }
    let targets = [
      ("port", other, "http://127.0.0.1:\(other.port)/\(name)"),
      ("name", server, "http://localhost:\(server.port)/\(name)"),
    ]
    for (kind, at, target) in targets {
      await load(server.redirecting(to: "\(target)/\(kind)"), secret)
      let landed = at.headers(of: "/\(name)/\(kind)")
      check(landed != nil, "\(client), another \(kind): the redirect goes on")
      check(landed?["x-gateway"] == nil, "\(client), another \(kind): without the user's header")
      check(landed?["authorization"] == nil, "\(client), another \(kind): without the session")
      check(
        landed?["accept"] == "image/png" && landed?["accept-encoding"] == "identity",
        "\(client), another \(kind): with what the answer depends on"
      )
    }
    await load(server.redirecting(to: "http://127.0.0.1:\(server.port)/\(name)/same"), secret)
    check(server.headers(of: "/\(name)/same")?["x-gateway"] == "secret", "\(client), same server: with the header")

    // Out, then back: the address in the middle chose where it leads.
    let back = "http://127.0.0.1:\(server.port)/\(name)/back"
    await load(server.redirecting(to: other.redirecting(to: back).absoluteString), secret)
    check(server.headers(of: "/\(name)/back") != nil, "\(client), there and back: the redirect goes on")
    check(server.headers(of: "/\(name)/back")?["x-gateway"] == nil, "\(client), there and back: without the header")
  }

  static func request(_ url: URL, _ headers: [String: String]) -> URLRequest {
    var request = URLRequest(url: url)
    headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
    return request
  }

  static func libraries() async throws {
    // Unguarded, the header does follow: what the checks below would miss if URLSession dropped it by itself.
    let bare = LibraryDelegate()
    let session = URLSession(configuration: .ephemeral, delegate: bare, delegateQueue: nil)
    let server = try await RedirectServer(), other = try await RedirectServer()
    await bare.load(request(server.redirecting(to: "http://127.0.0.1:\(other.port)/bare"), secret), in: session)
    check(other.headers(of: "/bare")?["x-gateway"] == "secret", "control: a bare delegate lets the header follow")

    // A Host the user set names their own server: the other one would look for it among its sites.
    let named = secret.merging(["Host": "jf.internal"]) { $1 }
    await bare.load(request(server.redirecting(to: "http://127.0.0.1:\(other.port)/bare-host"), named), in: session)
    check(other.headers(of: "/bare-host")?["host"] == "jf.internal", "control: a bare delegate lets Host follow")

    check(RedirectHeaderGuard.install(on: LibraryDelegate.self), "a delegate that handles redirects is guarded")
    check(!RedirectHeaderGuard.install(on: NSObject.self), "one that does not is reported")
    check(!RedirectHeaderGuard.install(on: NSClassFromString("NoSuchClass")), "a missing one is reported")

    await bare.load(request(server.redirecting(to: "http://127.0.0.1:\(other.port)/host"), named), in: session)
    check(other.headers(of: "/host")?["host"] == "127.0.0.1:\(other.port)", "another server is asked by its own name")

    let before = bare.redirects
    try await redirects("library") { await bare.load(request($0, $1), in: session) }
    check(bare.redirects == before + 5, "the library's own method still runs, once a redirect")

    // A refusal by the library stays one.
    bare.refuses = true
    await bare.load(request(server.redirecting(to: "http://127.0.0.1:\(other.port)/refused"), secret), in: session)
    check(other.headers(of: "/refused") == nil, "a redirect the library refuses is not followed")
    bare.refuses = false

    // A form sent on to another address arrives whole. React Native sets its length itself.
    var form = request(server.redirecting(to: "http://127.0.0.1:\(other.port)/form", status: 307), secret)
    form.httpMethod = "POST"
    form.httpBody = Data("a=1&b=2".utf8)
    form.setValue("7", forHTTPHeaderField: "Content-Length")
    form.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    await bare.load(form, in: session)
    let sent = other.headers(of: "/form")
    check(sent?["content-length"] == "7", "a form keeps its length")
    check(sent?["content-type"] == "application/x-www-form-urlencoded", "and its type")
    check(sent?["x-gateway"] == nil, "without the user's header")
    server.stop()
    other.stop()
  }

  /// A header missing from what the server read has to be one that was not sent.
  static func wholeRequests() async throws {
    let server = try await RedirectServer()
    await server.receive(pieces: ["GET /pieces HTTP/1.1\r\nHost: jf.example\r\n", "X-Gateway: secret\r\n\r\n"])
    check(server.headers(of: "/pieces")?["x-gateway"] == "secret", "control: a request in two pieces is read whole")
    server.stop()
  }

  static func main() async throws {
    let images = FileManager.default.temporaryDirectory.appendingPathComponent("redirect-headers-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: images) }

    rule()
    try await wholeRequests()
    try await libraries()
    try await redirects("player image") { url, headers in
      _ = await RemoteImageLoader(dir: images, maxBytes: 1_000_000).load(url, headers: headers) { $0 }
    }
    let sheets = URLSession(configuration: TrickplaySession.configuration())
    try await redirects("trickplay") { url, headers in
      _ = try? await TrickplaySession.data(url, headers: headers, in: sheets)
    }
    try await redirects("lock screen") { url, headers in
      await MainActor.run {
        MPVNowPlayingManager.shared.setMetadata(
          title: "Track", artist: nil, albumTitle: nil, artworkUrl: url.absoluteString, artworkHeaders: headers
        )
      }
      // It says nothing when the image is there.
      try? await Task.sleep(nanoseconds: 700_000_000)
    }

    if failures.isEmpty {
      print("PASS: redirect headers (\(cases) cases)")
    } else {
      failures.forEach { print("FAIL: " + $0) }
      exit(1)
    }
  }
}

/// A library's delegate, as the three the app guards: it hands each redirect back as it came.
final class LibraryDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  var refuses = false
  private(set) var redirects = 0
  private var finished: CheckedContinuation<Void, Never>?

  func load(_ request: URLRequest, in session: URLSession) async {
    await withCheckedContinuation { continuation in
      finished = continuation
      session.dataTask(with: request).resume()
    }
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    redirects += 1
    completionHandler(refuses ? nil : request)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    // Taken out first: once resumed, the caller may start the next load.
    let done = finished
    finished = nil
    done?.resume()
  }
}

/// Redirects `/go?to=` where it says, answers anything else with an image, and keeps the headers of each request.
final class RedirectServer: @unchecked Sendable {
  private let listener: NWListener
  private let queue = DispatchQueue(label: "redirect-server")
  private var received: [String: [String: String]] = [:]

  init() async throws {
    listener = try NWListener(using: .tcp, on: .any)
    listener.newConnectionHandler = { [weak self] connection in
      guard let self else { return }
      connection.start(queue: self.queue)
      self.read(connection)
    }
    try await withCheckedThrowingContinuation { (ready: CheckedContinuation<Void, Error>) in
      listener.stateUpdateHandler = { [listener] state in
        switch state {
        case .ready: ready.resume()
        case .failed(let error): ready.resume(throwing: error)
        default: return
        }
        listener.stateUpdateHandler = nil
      }
      listener.start(queue: queue)
    }
  }

  var port: UInt16 { listener.port!.rawValue }

  func redirecting(to target: String, status: Int = 302) -> URL {
    var url = URLComponents(string: "http://127.0.0.1:\(port)/go")!
    // Whole, for a target that redirects in turn.
    url.queryItems = [
      URLQueryItem(name: "status", value: "\(status)"),
      URLQueryItem(name: "to", value: Data(target.utf8).base64EncodedString()),
    ]
    return url.url!
  }

  /// By lowercase name, nil when nothing asked for `path`.
  func headers(of path: String) -> [String: String]? { queue.sync { received[path] } }

  func stop() { queue.sync { listener.cancel() } }

  /// Sends a request to this server piece by piece, and waits for its answer.
  func receive(pieces: [String]) async {
    let client = NWConnection(host: "127.0.0.1", port: listener.port!, using: .tcp)
    client.start(queue: DispatchQueue(label: "pieces"))
    for piece in pieces {
      client.send(content: Data(piece.utf8), completion: .contentProcessed { _ in })
      try? await Task.sleep(nanoseconds: 200_000_000)
    }
    await withCheckedContinuation { (answered: CheckedContinuation<Void, Never>) in
      client.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { _, _, _, _ in answered.resume() }
    }
    client.cancel()
  }

  /// Until the blank line that ends the headers. A request cut before it is not recorded: a header it lacks may only
  /// not have come yet.
  private func read(_ connection: NWConnection, after start: Data = Data()) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, isComplete, error in
      let request = start + (data ?? Data())
      if request.range(of: Data("\r\n\r\n".utf8)) != nil {
        let answer = self.answer(String(decoding: request, as: UTF8.self))
        connection.send(content: answer, completion: .contentProcessed { _ in connection.cancel() })
      } else if isComplete || error != nil {
        connection.cancel()
      } else {
        self.read(connection, after: request)
      }
    }
  }

  private func answer(_ request: String) -> Data {
    let lines = request.components(separatedBy: "\r\n")
    let path = lines[0].split(separator: " ").dropFirst().first.map(String.init) ?? ""
    let url = URLComponents(string: path)
    if url?.path == "/go", let items = url?.queryItems,
       let to = items.first(where: { $0.name == "to" })?.value.flatMap({ Data(base64Encoded: $0) }),
       let status = items.first(where: { $0.name == "status" })?.value {
      let target = String(decoding: to, as: UTF8.self)
      return Data("HTTP/1.1 \(status) Moved\r\nLocation: \(target)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)
    }
    var headers: [String: String] = [:]
    for line in lines.dropFirst().prefix(while: { !$0.isEmpty }) {
      let parts = line.split(separator: ":", maxSplits: 1)
      if parts.count == 2 { headers[parts[0].lowercased()] = parts[1].trimmingCharacters(in: .whitespaces) }
    }
    received[path] = headers
    return Data("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".utf8)
  }
}
