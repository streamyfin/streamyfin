import Expo
import ExpoModulesCore
import React
import UIKit

/// Sets the URLSession configuration of React Native's networking (XMLHttpRequest, axios) and of expo/fetch before
/// either makes a request: both read it once, when they create their session.
public class NetworkSessionAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    RCTSetCustomNSURLSessionConfigurationProvider { NetworkSessionConfiguration.make() }
    ExpoFetchCustomExtension.setCustomURLSessionConfigurationProvider { NetworkSessionConfiguration.make() }
    // Off the main thread: opening the cache reads the disk, and nothing at launch waits for it.
    DispatchQueue.global(qos: .utility).async { ResponseCacheReset.runOnce() }
    return true
  }
}
