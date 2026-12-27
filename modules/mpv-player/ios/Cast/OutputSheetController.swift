import Foundation

/// What the sheet hands back to the platform: AirPlay's picker, Play Services' dialog, the remote, closing, the
/// player's video handed off to the receiver, the receiver's video going on here, and a Play On device's remote control.
enum OutputSheetOutput: Equatable {
  case openAirPlay, resolvePlayServices, remote, dismiss, handOff, playHere, pad
}

/// What the screen that opened the sheet knows, and the hub does not.
struct OutputSheetEnvironment {
  var playServices: PlayServicesStatus = .available
  var airPlay: AirPlayInput?
  var thisDevice: ThisDeviceKind = .phone
  var playingHere: String?
  var receiverTitle: String?
  var receiverPlaying = false
  var receiverGoesOnHere = false
  /// Opened from the player: a receiver connected from the sheet takes the video instead of drawing the panel.
  var handOff = false
  var canMute = true
  var canSteer = false
}

/// The output sheet's behaviour, on the hub: discovery while it is open, the requests a tap makes, and the
/// slider held between a release and the receiver's echo. Main thread only, like the hub. The same
/// controller as OutputSheetController.kt.
final class OutputSheetController: RemoteTargetListener {
  var environment = OutputSheetEnvironment() {
    didSet { publish() }
  }
  var onState: ((OutputSheetState) -> Void)?
  var onOutput: ((OutputSheetOutput) -> Void)?
  private(set) var state: OutputSheetState = .list([])

  private let hub: RemoteTargetHub
  private let schedule: (Double, @escaping () -> Void) -> (() -> Void)
  private var isOpen = false
  private var searchTimedOut = false
  private var showingList = false
  private var dragged: Double?
  private var held: Double?
  /// The level the rest sent for a drag still under the finger: its release then asks nothing more.
  private var restSent: Double?
  private var requestedId: String?
  /// The receiver whose connection brings the panel back over the list "Change" opened.
  private var panelOn: String?
  /// The receiver the sheet asked for and waits to see connected, if any.
  var awaitedReceiver: String? { panelOn }
  private var removeListener: (() -> Void)?
  private var cancelSearch: (() -> Void)?
  private var cancelSettle: (() -> Void)?
  private var cancelRest: (() -> Void)?

  init(hub: RemoteTargetHub, schedule: @escaping (Double, @escaping () -> Void) -> (() -> Void)) {
    self.hub = hub
    self.schedule = schedule
    state = outputSheetState(input())
  }

  func open() {
    guard !isOpen else { return }
    isOpen = true
    searchTimedOut = false
    removeListener = hub.addListener(self)
    hub.startDiscovery(owner: RemoteTargetHub.sheetDiscovery)
    cancelSearch = schedule(RemoteTargetConstants.outputSearchTimeoutMs) { [weak self] in
      guard let self else { return }
      cancelSearch = nil
      searchTimedOut = true
      publish()
    }
    publish()
  }

  func close() {
    guard isOpen else { return }
    isOpen = false
    cancelSearch?()
    cancelSearch = nil
    cancelSettle?()
    cancelSettle = nil
    cancelRest?()
    cancelRest = nil
    removeListener?()
    removeListener = nil
    hub.stopDiscovery(owner: RemoteTargetHub.sheetDiscovery)
    // The sheet showed the last failure while it was open: the next opening starts clean.
    hub.clearFailure()
    showingList = false
    dragged = nil
    held = nil
    restSent = nil
    requestedId = nil
    panelOn = nil
  }

  func tap(_ row: OutputRow) {
    switch row {
    case let .device(id, _, _, _), let .playOnDevice(id, _, _, _):
      connect(id)
    case let .thisDevice(_, _, continueHere):
      // The receiver's video goes on here: JS reads where the receiver is before it stops it.
      if continueHere {
        onOutput?(.playHere)
        return
      }
      // Playback comes back to this phone: the target stops (music comes back with its queue in B4).
      requestedId = nil
      panelOn = nil
      if hub.snapshot.phase != .none { hub.disconnect(stopPlayback: true) }
      onOutput?(.dismiss)
    case .airPlay:
      onOutput?(.openAirPlay)
    case let .status(status):
      if status == .playServicesMissing || status == .playServicesUpdate { onOutput?(.resolvePlayServices) }
    }
  }

  /// A connection or a switch on its way: the session goes, the asked receiver with it.
  func cancel() {
    requestedId = nil
    panelOn = nil
    hub.disconnect(stopPlayback: true)
    publish()
  }

  func change() {
    showingList = true
    publish()
  }

  func dragVolume(_ level: Double) {
    dragged = min(max(level, 0), 1)
    restSent = nil
    // A release that never comes must not leave the level unsent: a slider left still counts as released.
    cancelRest?()
    cancelRest = schedule(RemoteTargetConstants.volumeDragRestMs) { [weak self] in
      guard let self else { return }
      cancelRest = nil
      if let level = dragged {
        releaseVolume(level)
        restSent = level
      }
    }
    publish()
  }

  /// Sent once, at the release; the slider keeps that level until the receiver echoes it, or a moment.
  func releaseVolume(_ level: Double) {
    cancelRest?()
    cancelRest = nil
    let sent = min(max(level, 0), 1)
    let rested = restSent
    restSent = nil
    if rested == sent { return }
    dragged = nil
    held = sent
    hub.setVolume(sent)
    cancelSettle?()
    cancelSettle = schedule(RemoteTargetConstants.volumeSettleMs) { [weak self] in
      guard let self else { return }
      cancelSettle = nil
      held = nil
      publish()
    }
    publish()
  }

  func toggleMute() {
    hub.setMuted(!hub.snapshot.muted)
  }

  /// The one end action: it closes the receiver app, as the end of a session this phone launched does anyway, and the
  /// sheet, as the Cast SDK's dialog does.
  func stop() {
    requestedId = nil
    panelOn = nil
    hub.disconnect(stopPlayback: true)
    onOutput?(.dismiss)
  }

  /// The Play On panel's other end action: the device goes on playing.
  func disconnect() {
    requestedId = nil
    panelOn = nil
    hub.disconnect(stopPlayback: false)
    onOutput?(.dismiss)
  }

  func remote() {
    onOutput?(.remote)
  }

  /// The panel's "Play on", drawn only while it can hand off.
  func handOff() {
    onOutput?(.handOff)
  }

  /// The panel's remote control row, of an idle Play On device.
  func pad() {
    onOutput?(.pad)
  }

  func remoteTargetDidChange(_ snapshot: RemoteTargetSnapshot) {
    if let sent = held, let level = snapshot.volume, abs(level - sent) <= RemoteTargetConstants.volumeEchoTolerance {
      held = nil
      cancelSettle?()
      cancelSettle = nil
    }
    // The asked receiver took the session, or refused it: the state says so from now on. The receiver a switch
    // leaves is the target until its session ends, which takes nothing.
    if let asked = requestedId {
      let took = snapshot.target?.id == asked && (snapshot.phase == .connecting || snapshot.phase == .connected)
      if took || snapshot.failedTarget?.id == asked { requestedId = nil }
    }
    var arrived = false
    if let panel = panelOn {
      if snapshot.error != nil, snapshot.failedTarget?.id == panel { panelOn = nil }
      if snapshot.phase == .connected, snapshot.target?.id == panel {
        panelOn = nil
        showingList = false
        arrived = true
      }
    }
    publish()
    // From the player, the receiver the sheet asked for takes the video as soon as it is connected.
    if arrived, environment.handOff { onOutput?(.handOff) }
  }

  func remoteTargetDevicesDidChange(_ devices: [TargetDevice]) {
    publish()
  }

  private func connect(_ deviceId: String) {
    let holder = hub.snapshot.target
    // The receiver already there, which discovery may have lost: back to its panel. During a switch the sheet
    // asked for, it is a request like another's.
    if holder?.id == deviceId, requestedId == nil {
      _ = hub.connect(deviceId: deviceId)
      showingList = false
      publish()
      return
    }
    // Over a session the hub waits for its end: the row shows the request meanwhile, and the list stays until the
    // asked receiver is connected. Set before the request, as a port can refuse inside it; a refused request
    // leaves a switch on its way as it was.
    let requested = requestedId
    let panel = panelOn
    requestedId = holder == nil ? nil : deviceId
    panelOn = deviceId
    guard hub.connect(deviceId: deviceId) else {
      requestedId = requested
      panelOn = panel
      return
    }
    publish()
  }

  private func input() -> OutputSheetInput {
    OutputSheetInput(
      snapshot: hub.snapshot, devices: hub.devices, discovering: isOpen, searchTimedOut: searchTimedOut,
      playServices: environment.playServices, airPlay: environment.airPlay, thisDevice: environment.thisDevice,
      playingHere: environment.playingHere, receiverTitle: environment.receiverTitle,
      receiverPlaying: environment.receiverPlaying, receiverGoesOnHere: environment.receiverGoesOnHere,
      showingList: showingList,
      draggedVolume: dragged ?? held, requestedId: requestedId, handOff: environment.handOff, canMute: environment.canMute,
      canSteer: environment.canSteer
    )
  }

  private func publish() {
    let next = outputSheetState(input())
    guard next != state else { return }
    state = next
    onState?(next)
  }
}
