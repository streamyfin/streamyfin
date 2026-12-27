import Foundation

/// The Jellyfin command a Play On device takes as it is (PlayOnCommand in Cast.types.ts).
enum PlayOnCommand: String {
  case moveUp = "MoveUp", moveDown = "MoveDown", moveLeft = "MoveLeft", moveRight = "MoveRight"
  case select = "Select", back = "Back", goHome = "GoHome", toggleContextMenu = "ToggleContextMenu"
  case toggleShuffle = "ToggleShuffle", repeatOff = "RepeatOff", repeatOne = "RepeatOne", repeatAll = "RepeatAll"
}

/// What native asks JS to do with the Play On device (PlayOnAction in Cast.types.ts): everything that talks to the
/// server is JS's.
enum PlayOnAction {
  case discover(active: Bool)
  case load(requestId: String, request: ReceiverPlayRequest)
  case play, pause, stop, next, previous
  case seek(positionSec: Double)
  /// A Jellyfin stream index, -1 turning the subtitles off.
  case audio(index: Int), subtitle(index: Int)
  case volume(level: Double), mute(muted: Bool)
  case command(PlayOnCommand)
  case text(String), message(String)

  var body: [String: Any] {
    switch self {
    case .discover(let active): return ["type": "discover", "active": active]
    case .load(let requestId, let request):
      return ["type": "load", "requestId": requestId, "request": Self.body(of: request)]
    case .play: return ["type": "play"]
    case .pause: return ["type": "pause"]
    case .stop: return ["type": "stop"]
    case .next: return ["type": "next"]
    case .previous: return ["type": "previous"]
    case .seek(let positionSec): return ["type": "seek", "positionSec": positionSec]
    case .audio(let index): return ["type": "audio", "index": index]
    case .subtitle(let index): return ["type": "subtitle", "index": index]
    case .volume(let level): return ["type": "volume", "level": level]
    case .mute(let muted): return ["type": "mute", "muted": muted]
    case .command(let name): return ["type": "command", "name": name.rawValue]
    case .text(let text): return ["type": "text", "text": text]
    case .message(let text): return ["type": "message", "text": text]
    }
  }

  // ReceiverPlayRequest in Cast.types.ts, a field without a value left out as JS leaves it out.
  private static func body(of request: ReceiverPlayRequest) -> [String: Any] {
    var body: [String: Any] = [
      "items": request.items.map { item -> [String: Any] in
        var entry: [String: Any] = ["isFolder": item.isFolder]
        if let id = item.id { entry["id"] = id }
        if let name = item.name { entry["name"] = name }
        if let type = item.type { entry["type"] = type }
        if let mediaType = item.mediaType { entry["mediaType"] = mediaType }
        return entry
      }
    ]
    if let value = request.startIndex { body["startIndex"] = value }
    if let value = request.startPositionTicks { body["startPositionTicks"] = value }
    if let value = request.mediaSourceId { body["mediaSourceId"] = value }
    if let value = request.audioStreamIndex { body["audioStreamIndex"] = value }
    if let value = request.subtitleStreamIndex { body["subtitleStreamIndex"] = value }
    if let value = request.liveStreamId { body["liveStreamId"] = value }
    return body
  }
}

/// The Jellyfin devices as the hub reaches them: JS lists them and talks to them, nothing is dialled from here, so a
/// connection is up as soon as it is asked. Main thread only, like every port.
final class PlayOnTargetPort: TargetPort {
  static let shared = PlayOnTargetPort()
  static let deviceGone = "The device is no longer listed"

  /// JS, once it listens, with the device a command is for. One set while someone already looks is told so: a JS
  /// reload keeps the port, and its discovery, which would otherwise never be said again.
  var onAction: ((String?, PlayOnAction) -> Void)? {
    didSet { if discovering { onAction?(nil, .discover(active: true)) } }
  }

  private var listed: [TargetDevice] = []
  private var current: TargetDevice?
  private var events: TargetPortEvents?
  private var discovering = false

  func start(events: TargetPortEvents) { self.events = events }

  func stop() { events = nil }

  func devices() -> [TargetDevice] { listed }

  func setDevices(_ devices: [TargetDevice]) {
    listed = devices
    events?.devicesChanged(devices)
  }

  func startDiscovery() {
    guard !discovering else { return }
    discovering = true
    onAction?(nil, .discover(active: true))
  }

  func stopDiscovery() {
    guard discovering else { return }
    discovering = false
    onAction?(nil, .discover(active: false))
  }

  /// An action of the connected device.
  func dispatch(_ action: PlayOnAction) {
    onAction?(current?.id, action)
  }

  func connect(_ device: TargetDevice) {
    guard listed.contains(where: { $0.id == device.id }) else {
      events?.sessionEvent("startFailed", device: device, error: Self.deviceGone)
      return
    }
    // The device left keeps playing.
    if let previous = current, previous.id != device.id { leave(previous) }
    current = device
    events?.sessionEvent("starting", device: device, error: nil)
    events?.sessionEvent("started", device: device, error: nil)
  }

  func disconnect(stopPlayback: Bool) {
    guard let left = current else {
      events?.sessionEvent("ended", device: nil, error: nil)
      return
    }
    if stopPlayback { dispatch(.stop) }
    leave(left)
  }

  /// JS no longer finds the device.
  func end(deviceId: String, error: String?) {
    guard let gone = current, gone.id == deviceId else { return }
    current = nil
    events?.sessionEvent("ended", device: gone, error: error)
  }

  /// The level JS last read of the connected device.
  func reportVolume(deviceId: String, level: Double, muted: Bool) {
    guard current?.id == deviceId else { return }
    events?.volumeChanged(level: level, muted: muted)
  }

  func setVolume(_ level: Double) { dispatch(.volume(level: level)) }

  func setMuted(_ muted: Bool) { dispatch(.mute(muted: muted)) }

  private func leave(_ device: TargetDevice) {
    events?.sessionEvent("ending", device: device, error: nil)
    current = nil
    events?.sessionEvent("ended", device: device, error: nil)
  }
}
