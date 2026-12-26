import Foundation

/// The URLSession configuration of every request JavaScript makes.
enum NetworkSessionConfiguration {
  static func make() -> URLSessionConfiguration {
    let configuration = URLSessionConfiguration.default
    // The in-memory cache of an ephemeral session: an answer is still reused within a run, and sign-in requests are
    // not cached. Images do not come through here: expo-image and the native views keep their own disk cache.
    configuration.urlCache = URLSessionConfiguration.ephemeral.urlCache
    // A custom configuration replaces the one React Native and expo/fetch build, cookie settings included.
    configuration.httpShouldSetCookies = true
    configuration.httpCookieAcceptPolicy = .always
    configuration.httpCookieStorage = .shared
    return configuration
  }
}
