import Expo
import ExpoModulesCore
import React
import UIKit
import os

private let log = Logger(
  subsystem: Bundle.main.bundleIdentifier ?? "streamyfin", category: "network-session"
)

/// Sets the URLSession configuration of React Native's networking (XMLHttpRequest, axios) and of expo/fetch before
/// either makes a request: both read it once, when they create their session. Keeps the headers of theirs, and of
/// expo-image's, to the server they are meant for.
public class NetworkSessionAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    RCTSetCustomNSURLSessionConfigurationProvider { NetworkSessionConfiguration.make() }
    ExpoFetchCustomExtension.setCustomURLSessionConfigurationProvider { NetworkSessionConfiguration.make() }
    guardRedirects()
    // Off the main thread: opening the cache reads the disk, and nothing at launch waits for it.
    DispatchQueue.global(qos: .utility).async { ResponseCacheReset.runOnce() }
    return true
  }

  /// A library that changed goes on unguarded rather than keep the app from starting: `redirectGuard.test.ts` is what
  /// fails first.
  private func guardRedirects() {
    let delegates: [(name: String, type: AnyClass?)] = [
      ("RCTHTTPRequestHandler", RCTHTTPRequestHandler.self),
      ("URLSessionSessionDelegateProxy", URLSessionSessionDelegateProxy.self),
      // expo-image's, which this module does not link.
      ("SDWebImageDownloader", NSClassFromString("SDWebImageDownloader")),
    ]
    for delegate in delegates where !RedirectHeaderGuard.install(on: delegate.type) {
      log.error("\(delegate.name, privacy: .public) no longer handles redirects: its headers follow them")
    }
  }
}
