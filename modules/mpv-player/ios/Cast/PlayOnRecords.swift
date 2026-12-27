import ExpoModulesCore

/// A Jellyfin device JS lists (PlayOnDevice in Cast.types.ts).
struct PlayOnDeviceRecord: Record {
  @Field var id: String = ""
  @Field var name: String = ""
  @Field var client: String?
  @Field var volume: Bool = false

  var device: TargetDevice {
    TargetDevice(id: id, name: name, model: client, kind: RemoteTarget.kindPlayOn, volume: volume)
  }
}

struct PlayOnCapabilitiesRecord: Record {
  @Field var seek: Bool = false
  @Field var skip: Bool = false
  @Field var audioTracks: Bool = false
  @Field var subtitleTracks: Bool = false
  @Field var volume: Bool = false
  @Field var mute: Bool = false
  @Field var navigate: Bool = false
  @Field var text: Bool = false
  @Field var message: Bool = false
  @Field var shuffle: Bool = false
  @Field("repeat") var repeatMode: Bool = false

  var capabilities: PlayOnCapabilities {
    PlayOnCapabilities(
      seek: seek, skip: skip, audioTracks: audioTracks, subtitleTracks: subtitleTracks, volume: volume, mute: mute,
      navigate: navigate, text: text, message: message, shuffle: shuffle, repeatMode: repeatMode
    )
  }
}

/// PlayOnPlaybackRecord in Cast.types.ts.
struct PlayOnPlaybackStateRecord: Record {
  @Field var deviceId: String = ""
  @Field var phase: String = "none"
  @Field var reconnecting: Bool = false
  @Field var stopRequested: Bool = false
  @Field var itemId: String?
  @Field var title: String?
  @Field var imageUrl: String?
  @Field var playMethod: String?
  @Field var goesOnHere: Bool = false
  @Field var positionSec: Double = 0
  @Field var durationSec: Double = 0
  @Field var audioIndex: Int = -1
  @Field var subtitleIndex: Int = -1
  @Field var queueItemIds: [String] = []
  @Field var playingIndex: Int = -1
  @Field var volume: Double?
  @Field var muted: Bool = false
  @Field var capabilities: PlayOnCapabilitiesRecord = PlayOnCapabilitiesRecord()

  var playback: PlayOnPlayback {
    PlayOnPlayback(
      phase: RemotePhase(rawValue: phase) ?? .none, reconnecting: reconnecting, stopRequested: stopRequested,
      itemId: itemId, title: title, imageUrl: imageUrl, playMethod: playMethod, goesOnHere: goesOnHere, positionSec: positionSec,
      durationSec: durationSec, audioIndex: audioIndex, subtitleIndex: subtitleIndex, queueItemIds: queueItemIds,
      playingIndex: playingIndex, volume: volume, muted: muted, capabilities: capabilities.capabilities
    )
  }
}

/// RemoteLoadResult in Cast.types.ts, as JS answers a load.
struct PlayOnLoadResultRecord: Record {
  @Field var outcome: String = "failed"
  @Field var error: String?

  var result: CastLoadResult { PlayOnEngine.loadResult(outcome: outcome, error: error) }
}
