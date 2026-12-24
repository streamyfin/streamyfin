import Foundation

/// Asks JS for the remote player from outside its screens: the local player's Remote, once that player is gone. A
/// request made while no module listens (a JS reload) is kept for the next mount; the event and the mount both take
/// it through `consume()`, so only one of them opens the player. Android's twin also serves the Cast notification.
/// Foundation only, so scripts/ios/test-remote-player-requests.sh compiles it alone.
final class RemotePlayerRequests {
  static let shared = RemotePlayerRequests()

  /// Seconds on CLOCK_MONOTONIC, which on Darwin counts sleep: a request kept while the phone slept is as old as it
  /// looks.
  private let clock: () -> TimeInterval
  private let lock = NSLock()
  private var requestedAt: TimeInterval?
  private var listener: (() -> Void)?
  private var listenerId = 0

  init(clock: @escaping () -> TimeInterval = { TimeInterval(clock_gettime_nsec_np(CLOCK_MONOTONIC)) / 1e9 }) {
    self.clock = clock
  }

  func request() {
    // Kept before it is announced: the listener's own consume() finds it.
    lock.lock()
    requestedAt = clock()
    let heard = listener
    lock.unlock()
    heard?()
  }

  /// How long ago the kept request was made, in ms, once; nil when none is kept. JS counts its wait from the
  /// request: one kept while no JS listened has waited already.
  func consume() -> Double? {
    lock.lock()
    defer { lock.unlock() }
    guard let at = requestedAt else { return nil }
    requestedAt = nil
    return max(0, (clock() - at) * 1000)
  }

  /// The module of the JS instance in place; the remover leaves a later module's listener alone.
  func listen(_ listener: @escaping () -> Void) -> () -> Void {
    lock.lock()
    defer { lock.unlock() }
    listenerId += 1
    let id = listenerId
    self.listener = listener
    return { [weak self] in
      guard let self else { return }
      self.lock.lock()
      defer { self.lock.unlock() }
      if self.listenerId == id { self.listener = nil }
    }
  }
}
