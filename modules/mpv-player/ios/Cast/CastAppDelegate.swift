import ExpoModulesCore
import UIKit

#if os(iOS) && !targetEnvironment(macCatalyst)
import GoogleCast

/// The Cast context, created once at launch and before any JS runs: the SDK resumes a saved
/// session on its own, and the module's listeners have to find the context there. The receiver is
/// the one of the channel in force at launch; a build that names none gets no context, and every
/// caller of `GCKCastContext.sharedInstance()` checks `isSharedInstanceInitialized()` first.
enum CastContextBootstrap {
  static func initializeIfNeeded() {
    guard !GCKCastContext.isSharedInstanceInitialized() else { return }
    let infoPlist = Bundle.main.infoDictionary ?? [:]
    let channel = CastMapping.receiverChannel(
      stored: UserDefaults.standard.string(forKey: CastMapping.storedChannelKey), infoPlist: infoPlist
    )
    guard let receiverId = CastMapping.receiverAppId(for: channel, infoPlist: infoPlist) else { return }
    let options = GCKCastOptions(discoveryCriteria: GCKDiscoveryCriteria(applicationID: receiverId))
    // A stop from this phone closes the receiver app too, as Android does; the stop reporter
    // relies on it to tell a user's stop from a lost connection.
    options.stopReceiverApplicationWhenEndingSession = true
    // There is no SDK button to tap any more: the option keeps the SDK from scanning, and iOS from asking for the
    // local network, from launch. The hub starts discovery when the output sheet opens.
    options.startDiscoveryAfterFirstTapOnCastButton = true
    options.suspendSessionsWhenBackgrounded = true
    // During a Cast session the volume buttons set the TV's level while the app is in front (Android does it with
    // no option, in the background too); the SDK shows nothing, the remote screen's indicator does. Its side
    // effect, accepted: Control Center's slider stays still and sets the TV too, without following its level.
    options.physicalVolumeButtonsWillControlDeviceVolume = true
    GCKCastContext.setSharedInstanceWith(options)
    GCKCastContext.sharedInstance().useDefaultExpandedMediaControls = CastMapping.useDefaultExpandedMediaControls
  }
}

public class CastAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    CastContextBootstrap.initializeIfNeeded()
    #if DEBUG
    // The device proof of the Cast engine, armed by `-CastEngineProbe YES` at launch.
    if UserDefaults.standard.bool(forKey: CastEngineProbeScript.launchArgument) { CastEngineProbe.arm() }
    // The device proof of the remote screen, armed by `-RemotePlayerProbe YES`: each
    // `expo.modules.mpvplayer.REMOTE_PLAYER_PROBE` Darwin notification then opens it over a fake TV.
    if UserDefaults.standard.bool(forKey: RemotePlayerProbe.launchArgument) { RemotePlayerProbe.arm() }
    // The device proof of the audio screen, armed by `-AudioPlayerProbe YES`: each
    // `expo.modules.mpvplayer.AUDIO_PLAYER_PROBE` Darwin notification then opens it on made up tracks.
    if UserDefaults.standard.bool(forKey: AudioPlayerProbe.launchArgument) { AudioPlayerProbe.arm() }
    // The device proof of the remote target, armed by `-CastTargetProbe <part of a receiver's name>`
    // (`-CastTargetProbeKeep YES` leaves the session up, `-CastTargetProbeHold <ms>` holds it longer,
    // `-CastTargetProbeBack YES` asks the receiver a switch leaves again before its session ends,
    // `-CastTargetProbeStop NO` leaves the receiver playing, `-CastTargetProbeVolume <0 to 1>` sets its volume,
    // `-CastTargetProbeMute YES|NO` its mute, `-CastTargetProbeSheet YES` opens the output sheet).
    if let name = UserDefaults.standard.string(forKey: CastTargetProbe.launchArgument), !name.isEmpty {
      let keep = UserDefaults.standard.bool(forKey: CastTargetProbe.keepArgument)
      let hold = UserDefaults.standard.double(forKey: CastTargetProbe.holdArgument)
      let holdMs = hold > 0 ? hold : CastTargetProbe.connectedHoldMs
      let next = UserDefaults.standard.string(forKey: CastTargetProbe.thenArgument)
      let back = UserDefaults.standard.bool(forKey: CastTargetProbe.backArgument)
      // Absent means stop, as the probe always did.
      let stop = UserDefaults.standard.object(forKey: CastTargetProbe.stopArgument) == nil
        || UserDefaults.standard.bool(forKey: CastTargetProbe.stopArgument)
      let volume = UserDefaults.standard.object(forKey: CastTargetProbe.volumeArgument) == nil
        ? nil : UserDefaults.standard.double(forKey: CastTargetProbe.volumeArgument)
      let mute = UserDefaults.standard.object(forKey: CastTargetProbe.muteArgument) == nil
        ? nil : UserDefaults.standard.bool(forKey: CastTargetProbe.muteArgument)
      let sheet = UserDefaults.standard.bool(forKey: CastTargetProbe.sheetArgument)
      DispatchQueue.main.async {
        CastTargetProbe.run(
          deviceName: name, keep: keep, holdMs: holdMs, then: next, back: back, stop: stop, volume: volume, mute: mute,
          sheet: sheet
        )
      }
    }
    #endif
    return true
  }
}
#else
/// tvOS and Catalyst carry no Cast: the subscriber exists for the module config, and does nothing.
public class CastAppDelegate: ExpoAppDelegateSubscriber {}
#endif
