import Foundation

/// The SDK's raw enum values as the names the JS side reads (see Cast.types.ts). No
/// GoogleCast import, so the harness in scripts/ios/test-cast-mapping.sh compiles it alone.
/// The receiver a build launches: the stable one, or the beta one that gets every change first.
enum CastReceiverChannel: String, CaseIterable {
  case stable, beta
}

enum CastMapping {
  /// Written by the app's config plugin (plugins/withCast.ts), which alone names the receivers.
  static let stableAppIdKey = "StreamyfinCastStableAppId"
  static let betaAppIdKey = "StreamyfinCastBetaAppId"
  static let defaultChannelKey = "StreamyfinCastDefaultChannel"
  /// The user's choice, kept natively so the next launch reads it before any JS runs. A launch argument of
  /// the same name (`-StreamyfinCastReceiverChannel beta`) overrides it for that launch.
  static let storedChannelKey = "StreamyfinCastReceiverChannel"
  /// The SDK presents no expanded controls: the app's remote player replaced them, and the app shows
  /// neither the SDK's Cast dialog nor its mini controller.
  static let useDefaultExpandedMediaControls = false

  /// GCKCastState: noDevicesAvailable 0, notConnected 1, connecting 2, connected 3.
  static func castStateName(_ rawValue: Int) -> String? {
    switch rawValue {
    case 0: return "noDevicesAvailable"
    case 1: return "notConnected"
    case 2: return "connecting"
    case 3: return "connected"
    default: return nil
    }
  }

  /// GCKMediaPlayerState: unknown 0, idle 1, playing 2, paused 3, buffering 4, loading 5.
  static func playerStateName(_ rawValue: Int) -> String {
    switch rawValue {
    case 1: return "idle"
    case 2: return "playing"
    case 3: return "paused"
    case 4: return "buffering"
    case 5: return "loading"
    default: return "unknown"
    }
  }

  /// GCKMediaPlayerIdleReason: none 0, finished 1, cancelled 2, interrupted 3, error 4. The engine
  /// tells a natural end from a playback error by it.
  static func idleReasonName(_ rawValue: Int) -> String {
    switch rawValue {
    case 1: return "finished"
    case 2: return "cancelled"
    case 3: return "interrupted"
    case 4: return "error"
    default: return "none"
    }
  }

  /// Something plays on the receiver, with a title or without. Not once it stopped: a stop from the TV keeps the
  /// idle media and its metadata, and the output sheet would offer to stop it again. GCKMediaPlayerState: playing 2
  /// to loading 5.
  static func isPlaying(_ playerState: Int) -> Bool {
    (2...5).contains(playerState)
  }

  /// The title of what the receiver plays, none once it stopped.
  static func playingTitle(_ playerState: Int, title: String?) -> String? {
    isPlaying(playerState) ? title : nil
  }

  /// Whether this phone can go on with the receiver's media: a Jellyfin item (media another sender loaded has none),
  /// neither live TV, whose position means nothing here, nor audio, whose queue goes back with B4. The Jellyfin
  /// receiver gives its Audio items the music track metadata type, GCKMediaMetadataType 3, and every audio item, an
  /// audiobook among them (generic metadata), an audio/ content type.
  static func goesOnHere(metadataType: Int?, contentType: String?, itemId: String?, liveStreamId: String?) -> Bool {
    itemId != nil && liveStreamId == nil && metadataType != 3
      && contentType?.lowercased().hasPrefix("audio/") != true
  }

  /// GCKMediaTrackType text is 1. A subtitle change goes over the bus only when the media carries
  /// text tracks; without any, the receiver has to reload the stream to burn the subtitles in.
  static func hasTextTracks(_ trackTypes: [Int]) -> Bool {
    trackTypes.contains(1)
  }

  /// Nil only when the session ended without an error, which the SDK reports for a stop
  /// asked from this phone; that stop also closes the receiver app. Any other end may leave
  /// the TV playing, and the stop reporter checks on it.
  static func sessionEndError(_ error: Error?) -> String? {
    guard let error = error as NSError? else { return nil }
    return "\(error.domain) \(error.code): \(error.localizedDescription)"
  }

  /// What a status request answers JS. Nil says the receiver has no media, which only an answer on the client the
  /// session holds now can say. Unanswered (a timeout, a failure, a resume that handed the session a new client), the
  /// record held goes as not fresh, and with none held, only that.
  static func requestedStatus(_ record: [String: Any?]?, answered: Bool) -> [String: Any?]? {
    guard var record else { return answered ? nil : ["fresh": false] }
    record["fresh"] = answered
    return record
  }

  /// The stored choice while it names a channel, else the build's default, else stable: a damaged or
  /// unknown value never leaves the app without a receiver.
  static func receiverChannel(stored: String?, infoPlist: [String: Any]) -> CastReceiverChannel {
    if let stored, let channel = CastReceiverChannel(rawValue: stored) { return channel }
    if let name = infoPlist[defaultChannelKey] as? String, let channel = CastReceiverChannel(rawValue: name) {
      return channel
    }
    return .stable
  }

  /// The channel's own receiver, nil when the build wrote none. No fallback to another receiver: a cast
  /// must never land on one the build did not name, so Cast is unavailable instead.
  static func receiverAppId(for channel: CastReceiverChannel, infoPlist: [String: Any]) -> String? {
    let key = channel == .stable ? stableAppIdKey : betaAppIdKey
    guard let id = infoPlist[key] as? String, !id.isEmpty else { return nil }
    return id
  }

  /// Keeps the user's choice for the next launch, or removes it for nil or an unknown name so the build's
  /// default applies again. Returns the channel the next launch reads.
  @discardableResult
  static func storeReceiverChannel(_ name: String?, in defaults: UserDefaults, infoPlist: [String: Any]) -> CastReceiverChannel {
    if let name, let channel = CastReceiverChannel(rawValue: name) {
      defaults.set(channel.rawValue, forKey: storedChannelKey)
    } else {
      defaults.removeObject(forKey: storedChannelKey)
    }
    return receiverChannel(stored: defaults.string(forKey: storedChannelKey), infoPlist: infoPlist)
  }
}
