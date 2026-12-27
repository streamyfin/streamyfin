import Foundation

/// Hears the target state and the receivers through the hub.
protocol RemoteTargetListener: AnyObject {
  func remoteTargetDidChange(_ snapshot: RemoteTargetSnapshot)
  func remoteTargetDevicesDidChange(_ devices: [TargetDevice])
  /// A Stop waits for the server to have `device`'s receiver stop: the module asks JS to look for it there.
  func receiverStopping(_ device: TargetDevice)
}

extension RemoteTargetListener {
  func receiverStopping(_ device: TargetDevice) {}
}

/// What a port tells the hub: the SDK's session events, under the names the module emits, and what discovery sees.
protocol TargetPortEvents: AnyObject {
  func sessionEvent(_ event: String, device: TargetDevice?, error: String?)
  /// The same, with the SDK's status code for `error` when the SDK gave one.
  func sessionEvent(_ event: String, device: TargetDevice?, error: String?, code: Int?)
  func devicesChanged(_ devices: [TargetDevice])
  /// The receiver's volume, 0 to 1, and its mute, as the SDK reports them for the current session.
  func volumeChanged(level: Double, muted: Bool)
  /// A Stop stopped `device`'s media and waits for the server to have the receiver's stop: see receiverStopReported.
  func receiverStopping(_ device: TargetDevice)
}

extension TargetPortEvents {
  func sessionEvent(_ event: String, device: TargetDevice?, error: String?, code: Int?) {
    sessionEvent(event, device: device, error: error)
  }

  func volumeChanged(level: Double, muted: Bool) {}

  func receiverStopping(_ device: TargetDevice) {}
}

/// The receivers as the hub reaches them: the Cast SDK (GoogleCastTargetPort), or the fake ones a
/// tier 1 build asks for. Main thread only, like the SDK.
protocol TargetPort: AnyObject {
  /// A session already running when the port starts is reported as resumed.
  func start(events: TargetPortEvents)
  func stop()
  func devices() -> [TargetDevice]
  func startDiscovery()
  func stopDiscovery()
  /// Always answered with session events: a connection the port cannot start ends in startFailed.
  func connect(_ device: TargetDevice)
  /// A connection asked while the session before it ended: a port whose device list can miss `device` for a moment
  /// then waits for it.
  func connectAfterEnd(_ device: TargetDevice)
  func disconnect(stopPlayback: Bool)
  /// The current session's receiver volume, 0 to 1; the state follows what the SDK reports back.
  func setVolume(_ level: Double)
  func setMuted(_ muted: Bool)
  /// The server has the stop of `deviceId`'s receiver, which a Stop waits for before it closes the receiver app.
  func receiverStopReported(deviceId: String)
}

extension TargetPort {
  func connectAfterEnd(_ device: TargetDevice) { connect(device) }
  func receiverStopReported(deviceId: String) {}
}

/// Where playback goes, for the whole process: the module publishes it to JS, and native callers
/// (the debug probe) read and drive it without JS in between. The hub reaches the receivers through
/// one port at a time and holds its listeners weakly. Main thread only; `snapshot` and `devices`
/// can be read from any thread.
final class RemoteTargetHub {
  static let shared = RemoteTargetHub()
  /// The app's own discovery request: the module, for JS.
  static let appDiscovery = "app"
  /// The debug probe's.
  static let probeDiscovery = "probe"
  /// The output sheet's, while it is open.
  static let sheetDiscovery = "sheet"
  /// The cause of a connection given up for want of an answer; the sheet reads it as a failed connection.
  static let connectTimedOut = "The receiver never answered the connection"

  private struct Listener {
    let token: Int
    weak var listener: RemoteTargetListener?
  }

  private var machine = RemoteTargetMachine()
  private var listeners: [Listener] = []
  private var nextToken = 0
  private var port: TargetPort?
  // Discovery runs while anyone still asks for it: each owner releases only its own request.
  private var discoveryOwners: Set<String> = []
  // Written on the main thread, read by the module's synchronous getter from the JS thread.
  private let lock = NSLock()
  private var publishedSnapshot = RemoteTargetSnapshot.none
  private var publishedDevices: [TargetDevice] = []

  var snapshot: RemoteTargetSnapshot { locked { publishedSnapshot } }
  var devices: [TargetDevice] { locked { publishedDevices } }
  /// True after a disconnect that asked to keep the receiver playing, until a connection after its end; the module
  /// marks the end it brings. The receiver keeps playing only when this session joined it: the session that
  /// launched the receiver app stops it at its end whatever it asks, on both SDKs (bench, 04/11).
  private(set) var disconnectedWithoutStop = false
  // The receiver that disconnect left, until its end comes: a connection back to it meanwhile leaves the mark to
  // that end, since the receiver may still play the session it ends; one to another receiver ends it with a stop.
  private var endWithoutStopFrom: String?
  var log: (String) -> Void = { _ in }
  /// The main queue's timers, set at install; without them a connection has no bound.
  var schedule: ((Double, @escaping () -> Void) -> (() -> Void))?
  // The receiver whose connection the bound watches, and how to call the bound off.
  private var boundFor: String?
  private var cancelBound: (() -> Void)?
  // While the hub gives a connection up, the port's end waits for the cause, so both land as one change.
  private var givingUp = false

  /// The same port again does nothing, so every JS reload can install it.
  func install(_ port: TargetPort) {
    if port === self.port { return }
    self.port?.stop()
    self.port = port
    // A target the old port reported means nothing to the new one.
    machine = RemoteTargetMachine()
    publish()
    updateDevices([])
    // The hub lists only what the port reports: the Android port lists none until it is asked to look, the
    // iOS port reports the SDK's list from its start.
    port.start(events: PortEvents(hub: self, port: port))
    if !discoveryOwners.isEmpty { port.startDiscovery() }
  }

  /// A new listener hears changes from now on; it reads `snapshot` and `devices` for the present.
  func addListener(_ listener: RemoteTargetListener) -> () -> Void {
    nextToken += 1
    let token = nextToken
    listeners.append(Listener(token: token, listener: listener))
    return { [weak self] in self?.listeners.removeAll { $0.token == token } }
  }

  /// False, with nothing changed, when the port does not know the device.
  func connect(deviceId: String) -> Bool {
    guard let port, let device = port.devices().first(where: { $0.id == deviceId }) else { return false }
    if endWithoutStopFrom != deviceId {
      disconnectedWithoutStop = false
      endWithoutStopFrom = nil
    }
    let current = snapshot
    let held = current.target?.id == deviceId && (current.phase == .connecting || current.phase == .connected)
    // The receiver already there asks nothing, unless a switch is taking its session away, or its session is lost:
    // the port then ends that session and starts the receiver anew.
    if held && !machine.isSwitching && !current.reconnecting { return true }
    // Announced before the port is asked: its first event can come back inside connect.
    if machine.connectRequested(device) { publish() }
    // Each request gets the whole bound: one made while another receiver still connects restarts it.
    boundFor = nil
    boundConnection(machine.snapshot)
    // While another device is connected, the port ends that session before this one starts: the
    // Android SDK does it on route selection, the iOS port asks for it.
    port.connect(device)
    return true
  }

  /// The state follows the port's events, ending then ended, not this call.
  func disconnect(stopPlayback: Bool) {
    disconnectedWithoutStop = !stopPlayback
    endWithoutStopFrom = stopPlayback ? nil : snapshot.target?.id
    machine.disconnectRequested()
    port?.disconnect(stopPlayback: stopPlayback)
  }

  /// Bounded to 0...1, and only for a connected receiver: the state follows what the SDK reports back.
  func setVolume(_ level: Double) {
    guard snapshot.phase == .connected else { return }
    port?.setVolume(min(max(level, 0), 1))
  }

  func setMuted(_ muted: Bool) {
    guard snapshot.phase == .connected else { return }
    port?.setMuted(muted)
  }

  func clearFailure() {
    if machine.clearFailure() { publish() }
  }

  /// Whether the receiver plays something, from each media status: an end once it plays nothing is no failure.
  func mediaChanged(playing: Bool) {
    machine.mediaChanged(playing: playing)
  }

  /// `owner` names who asks (`appDiscovery`, `probeDiscovery`); asking twice still takes one stop.
  func startDiscovery(owner: String) {
    if discoveryOwners.insert(owner).inserted, discoveryOwners.count == 1 { port?.startDiscovery() }
  }

  func stopDiscovery(owner: String) {
    if discoveryOwners.remove(owner) != nil, discoveryOwners.isEmpty { port?.stopDiscovery() }
  }

  fileprivate func sessionEvent(from port: TargetPort, _ event: String, device: TargetDevice?, error: String?, code: Int?) {
    guard port === self.port else { return }
    // The sheet reads a cause by its family; the SDK's own text is for the log.
    if let error { log("Cast session \(event): \(error)") }
    // A session the SDK starts on its own, from its dialog, is a new connection too; a session the SDK
    // kept, or one that came back, is no end of that disconnect any more.
    if event == "starting" || event == "endRefused" || event == "resumed" {
      disconnectedWithoutStop = false
      endWithoutStopFrom = nil
    }
    if event == "ended" || event == "startFailed" { endWithoutStopFrom = nil }
    if machine.sessionEvent(event, device: device, error: error, code: code) { publish() }
  }

  fileprivate func volumeChanged(from port: TargetPort, level: Double, muted: Bool) {
    guard port === self.port else { return }
    if machine.volumeChanged(level: level, muted: muted) { publish() }
  }

  fileprivate func devicesChanged(from port: TargetPort, _ devices: [TargetDevice]) {
    guard port === self.port else { return }
    updateDevices(devices)
  }

  fileprivate func receiverStopping(from port: TargetPort, _ device: TargetDevice) {
    guard port === self.port else { return }
    liveListeners().forEach { $0.receiverStopping(device) }
  }

  /// JS read the stop of `deviceId`'s receiver on the server: a Stop waiting for it closes the receiver app.
  func receiverStopReported(deviceId: String) {
    port?.receiverStopReported(deviceId: deviceId)
  }

  private func publish() {
    if givingUp { return }
    let next = machine.snapshot
    boundConnection(next)
    let changed: Bool = locked {
      guard next != publishedSnapshot else { return false }
      publishedSnapshot = next
      return true
    }
    guard changed else { return }
    liveListeners().forEach { $0.remoteTargetDidChange(next) }
  }

  // A connection the SDK leaves without an answer read Connecting for good: a TV gone at the touch (bench, 02/12). The
  // bound runs from the request, or from the end a switch waited for, until the state leaves Connecting; a session
  // reconnecting is the SDK's own to bring back or end.
  private func boundConnection(_ next: RemoteTargetSnapshot) {
    let target = next.phase == .connecting && !next.reconnecting ? next.target : nil
    if target?.id == boundFor { return }
    cancelBound?()
    cancelBound = nil
    boundFor = target?.id
    guard let target else { return }
    cancelBound = schedule?(RemoteTargetConstants.connectTimeoutMs) { [weak self] in self?.giveUp(target) }
  }

  // Ended with a stop, so a launch that comes up later closes at once: nothing plays on that TV behind the phone.
  private func giveUp(_ target: RemoteTarget) {
    cancelBound = nil
    boundFor = nil
    log("Cast session startFailed: \(Self.connectTimedOut)")
    givingUp = true
    disconnect(stopPlayback: true)
    givingUp = false
    // A session the SDK already held ends in its own time, or not at all: only an end the port gave at once makes this
    // a failure, otherwise the state follows the port's events.
    if machine.snapshot.phase == .none {
      _ = machine.sessionEvent(
        "startFailed", device: target.device, error: Self.connectTimedOut
      )
    }
    publish()
  }

  private func updateDevices(_ next: [TargetDevice]) {
    let changed: Bool = locked {
      guard next != publishedDevices else { return false }
      publishedDevices = next
      return true
    }
    guard changed else { return }
    liveListeners().forEach { $0.remoteTargetDevicesDidChange(next) }
  }

  private func liveListeners() -> [RemoteTargetListener] {
    listeners.removeAll { $0.listener == nil }
    return listeners.compactMap(\.listener)
  }

  private func locked<T>(_ read: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return read()
  }
}

/// One port's events: a port replaced, or stopped late, is no longer heard.
private final class PortEvents: TargetPortEvents {
  private weak var hub: RemoteTargetHub?
  private weak var port: TargetPort?

  init(hub: RemoteTargetHub, port: TargetPort) {
    self.hub = hub
    self.port = port
  }

  func sessionEvent(_ event: String, device: TargetDevice?, error: String?) {
    sessionEvent(event, device: device, error: error, code: nil)
  }

  func sessionEvent(_ event: String, device: TargetDevice?, error: String?, code: Int?) {
    guard let hub, let port else { return }
    hub.sessionEvent(from: port, event, device: device, error: error, code: code)
  }

  func volumeChanged(level: Double, muted: Bool) {
    guard let hub, let port else { return }
    hub.volumeChanged(from: port, level: level, muted: muted)
  }

  func devicesChanged(_ devices: [TargetDevice]) {
    guard let hub, let port else { return }
    hub.devicesChanged(from: port, devices)
  }

  func receiverStopping(_ device: TargetDevice) {
    guard let hub, let port else { return }
    hub.receiverStopping(from: port, device)
  }
}
