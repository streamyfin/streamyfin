import MediaPlayer
import UIKit

/// The artwork server: each address answers with a square of its own size, fails, or is held until `release`.
final class ArtworkServer: URLProtocol {
  static let lock = NSLock()
  static var sizes: [String: Int] = [:]
  static var held: [String: ArtworkServer] = [:]
  static var holds: Set<String> = []
  /// How many requests each address answered, a failure included, since its last `set`.
  static var answers: [String: Int] = [:]

  static func set(_ name: String, size: Int?, hold: Bool = false) {
    lock.lock()
    defer { lock.unlock() }
    sizes[name] = size
    answers[name] = 0
    if hold { holds.insert(name) } else { holds.remove(name) }
  }

  static func release(_ name: String) {
    lock.lock()
    let waiting = held.removeValue(forKey: name)
    lock.unlock()
    waiting?.answer()
  }

  static func isHolding(_ name: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return held[name] != nil
  }

  static func hasAnswered(_ name: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return answers[name, default: 0] > 0
  }

  override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "artwork.test" }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}

  override func startLoading() {
    let name = request.url!.lastPathComponent
    Self.lock.lock()
    let hold = Self.holds.contains(name)
    if hold { Self.held[name] = self }
    Self.lock.unlock()
    if !hold { answer() }
  }

  private func answer() {
    let name = request.url!.lastPathComponent
    Self.lock.lock()
    let size = Self.sizes[name]
    Self.lock.unlock()
    defer {
      Self.lock.lock()
      Self.answers[name, default: 0] += 1
      Self.lock.unlock()
    }
    guard let size else {
      client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
      return
    }
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let png = UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format).pngData { context in
      context.fill(CGRect(x: 0, y: 0, width: size, height: size))
    }
    let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: png)
    client?.urlProtocolDidFinishLoading(self)
  }
}

// The lock screen's image goes with the item it shows. Music and books share one manager with no stop between them:
// a book with no cover once showed the artwork of the track played before it, seen on an iPhone SE simulator.
@main
enum NowPlayingArtworkTests {
  static var failures: [String] = []
  static var cases = 0
  static let manager = MPVNowPlayingManager.shared

  static func check(_ name: String, _ actual: Int?, _ expected: Int?) {
    cases += 1
    if actual != expected {
      failures.append("\(name): got \(actual.map(String.init) ?? "no image"), expected \(expected.map(String.init) ?? "no image")")
    }
  }

  /// The side of the image the lock screen has, nil for none.
  static func shown() -> Int? {
    let artwork = MPNowPlayingInfoCenter.default().nowPlayingInfo?[MPMediaItemPropertyArtwork] as? MPMediaItemArtwork
    return artwork.map { Int($0.bounds.width) }
  }

  static func play(_ title: String, _ artwork: String?) {
    manager.setMetadata(
      title: title, artist: nil, albumTitle: nil, artworkUrl: artwork.map { "https://artwork.test/\($0)" }
    )
    manager.updatePlayback(position: 1, duration: 100, isPlaying: true)
  }

  /// Lets the answers under way reach the main queue and run there.
  static func settle() { RunLoop.main.run(until: Date().addingTimeInterval(0.3)) }

  /// The image shown once it is the one expected, or whatever is there after 10 seconds: a busy Mac is slow to load it.
  static func shown(waitingFor expected: Int) -> Int? {
    let deadline = Date().addingTimeInterval(10)
    while shown() != expected, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
    return shown()
  }

  static func waitUntilHeld(_ name: String) {
    let deadline = Date().addingTimeInterval(10)
    while !ArtworkServer.isHolding(name), Date() < deadline { Thread.sleep(forTimeInterval: 0.01) }
    precondition(ArtworkServer.isHolding(name), "the request for \(name) never started")
  }

  /// The address answered since its last `set`, and the manager heard it.
  static func waitUntilAnswered(_ name: String) {
    let deadline = Date().addingTimeInterval(10)
    while !ArtworkServer.hasAnswered(name), Date() < deadline { Thread.sleep(forTimeInterval: 0.01) }
    precondition(ArtworkServer.hasAnswered(name), "the request for \(name) was never answered")
    settle()
  }

  /// A track with its artwork on the lock screen, from a clean manager.
  static func startMusic() {
    manager.clear()
    ArtworkServer.set("track", size: 10)
    ArtworkServer.set("cover", size: 20)
    play("Track", "track")
    precondition(shown(waitingFor: 10) == 10, "the track's artwork never showed")
  }

  static func main() {
    URLProtocol.registerClass(ArtworkServer.self)

    startMusic()
    play("Book", nil)
    check("aBookWithNoCoverShowsNoImage", shown(), nil)
    settle()
    check("andNoneComesLater", shown(), nil)

    startMusic()
    play("Book", "cover")
    check("aBookWithACoverShowsIt", shown(waitingFor: 20), 20)

    // Each chapter sends the same address again.
    ArtworkServer.set("cover", size: 20)
    play("Chapter 2", "cover")
    check("theCoverStaysOnAChapterChange", shown(), 20)
    waitUntilAnswered("cover")
    check("andAfterIt", shown(), 20)
    ArtworkServer.set("cover", size: nil)
    play("Chapter 3", "cover")
    waitUntilAnswered("cover")
    check("theCoverStaysWithTheServerGone", shown(), 20)

    // As the library this engine replaced did for music and books.
    startMusic()
    ArtworkServer.set("cover", size: nil)
    play("Book", "cover")
    waitUntilAnswered("cover")
    check("aCoverThatFailsLeavesNoImage", shown(), nil)
    ArtworkServer.set("cover", size: 20)
    play("Chapter 2", "cover")
    check("andIsAskedForAgain", shown(waitingFor: 20), 20)

    // The track's image arrived, and waits for the main queue, when the book takes over.
    manager.clear()
    ArtworkServer.set("track", size: 10, hold: true)
    play("Track", "track")
    waitUntilHeld("track")
    ArtworkServer.release("track")
    Thread.sleep(forTimeInterval: 0.3)
    play("Book", nil)
    settle()
    check("aLateImageOfTheTrackBeforeIsDropped", shown(), nil)

    // The same after a stop.
    manager.clear()
    play("Track", "track")
    waitUntilHeld("track")
    ArtworkServer.release("track")
    Thread.sleep(forTimeInterval: 0.3)
    manager.clear()
    settle()
    manager.updatePlayback(position: 1, duration: 100, isPlaying: true)
    check("aLateImageIsDroppedAfterAStop", shown(), nil)

    // A cancelled request ends with an error: it is no failure of the image shown.
    startMusic()
    ArtworkServer.set("cover", size: 20, hold: true)
    play("Book", "cover")
    waitUntilHeld("cover")
    play("Track", "track")
    _ = shown(waitingFor: 10)
    settle()
    check("aCancelledRequestLeavesTheImageShown", shown(), 10)

    manager.clear()
    if failures.isEmpty {
      print("PASS: now playing artwork (\(cases) cases)")
    } else {
      failures.forEach { print("FAIL: " + $0) }
      exit(1)
    }
  }
}
