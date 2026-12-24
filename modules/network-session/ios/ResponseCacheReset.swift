import Foundation

/// Empties the disk cache once, on the first launch of a version whose requests no longer use it.
enum ResponseCacheReset {
  /// Renamed when trickplay sheets left the disk cache too, for the installs that had already emptied it once.
  static let doneKey = "networkSession.responseCacheReset.trickplay"

  static func runOnce(cache: URLCache = .shared, defaults: UserDefaults = .standard, settleTime: TimeInterval = 10) {
    guard !defaults.bool(forKey: doneKey) else { return }
    cache.removeAllCachedResponses()
    // The files go a moment after the call returns: an app closed before then empties the cache again next time.
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + settleTime) {
      defaults.set(true, forKey: doneKey)
    }
  }
}
