import Foundation

/// Empties the disk cache once, on the first launch of a version whose requests no longer use it.
enum ResponseCacheReset {
  static let doneKey = "networkSession.responseCacheReset"

  static func runOnce(cache: URLCache = .shared, defaults: UserDefaults = .standard) {
    guard !defaults.bool(forKey: doneKey) else { return }
    cache.removeAllCachedResponses()
    defaults.set(true, forKey: doneKey)
  }
}
