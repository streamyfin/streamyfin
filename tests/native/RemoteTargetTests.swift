import Foundation

// The output sheet reads where playback goes from this state alone, so every session event the SDK
// can send has to land on a state the sheet can draw. The same cases as RemoteTargetMachineTest.kt.
@main
enum RemoteTargetTests {
  static var failures: [String] = []
  static var cases = 0
  static let livingRoom = TargetDevice(id: "device-a", name: "Living room")
  static let bedroom = TargetDevice(id: "device-b", name: "Bedroom")

  static func check(_ name: String, _ ok: Bool) {
    cases += 1
    if !ok { failures.append(name) }
  }

  static func cast(_ device: TargetDevice) -> RemoteTarget {
    RemoteTarget(kind: "cast", id: device.id, name: device.name, volume: true)
  }

  static func state(
    _ phase: TargetPhase, _ target: RemoteTarget?, reconnecting: Bool = false, error: String? = nil,
    failedTarget: RemoteTarget? = nil, lost: Bool = false
  ) -> RemoteTargetSnapshot {
    RemoteTargetSnapshot(
      phase: phase, target: target, reconnecting: reconnecting, error: error, failedTarget: failedTarget, lost: lost
    )
  }

  static func connected(to device: TargetDevice) -> RemoteTargetMachine {
    let machine = RemoteTargetMachine()
    _ = machine.sessionEvent("started", device: device, error: nil)
    return machine
  }

  // A [String: Any?] lookup answers Any??: flattened, a key set to nil and a missing key both read nil.
  static func value(_ dictionary: [String: Any?]?, _ key: String) -> Any? {
    guard let dictionary, let entry = dictionary[key] else { return nil }
    return entry
  }

  final class Recording: RemoteTargetListener {
    var targets: [RemoteTargetSnapshot] = []
    var deviceLists: [[TargetDevice]] = []
    var stopping: [TargetDevice] = []
    var onTarget: (RemoteTargetSnapshot) -> Void = { _ in }

    func remoteTargetDidChange(_ snapshot: RemoteTargetSnapshot) {
      targets.append(snapshot)
      onTarget(snapshot)
    }

    func remoteTargetDevicesDidChange(_ devices: [TargetDevice]) { deviceLists.append(devices) }

    func receiverStopping(_ device: TargetDevice) { stopping.append(device) }
  }

  static func connectedHub(_ port: FakeTargetPort) -> RemoteTargetHub {
    let hub = RemoteTargetHub()
    hub.install(port)
    port.emit("started", livingRoom)
    return hub
  }

  // The hub holds the target for the whole process and talks to the SDK through a port: the same
  // cases as RemoteTargetHubTest.kt.
  static func hubCases() {
    // The sheet reads a cause by its family; the SDK's own text goes to the log.
    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      var lines: [String] = []
      hub.log = { lines.append($0) }
      port.emit("ended", livingRoom, error: "com.google.GCKError 5")
      port.emit("started", livingRoom)
      check("aFailureIsLoggedWithItsCause", lines.count == 1 && lines[0].contains("com.google.GCKError 5"))
    }

    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      port.emit("ended", livingRoom, error: "lost")
      let listener = Recording()
      _ = hub.addListener(listener)
      hub.clearFailure()
      check("aClearedFailureIsPublished", listener.targets == [.none] && hub.snapshot.error == nil)
    }

    // A connection the SDK leaves without an answer read Connecting for good: a TV gone at the touch (bench, 02/12).
    // Past the bound the hub gives it up, the port's end and the cause landing as one change, so a Play waiting on
    // the connection reads the cause and not a cancel.
    let bound = RemoteTargetConstants.connectTimeoutMs
    do {
      let port = FakeTargetPort(known: [livingRoom], endsOnDisconnect: true)
      let hub = RemoteTargetHub()
      hub.install(port)
      let clock = Clock()
      hub.schedule = clock.schedule
      let listener = Recording()
      _ = hub.addListener(listener)
      _ = hub.connect(deviceId: livingRoom.id)
      clock.advance(bound / 2)
      // The SDK saying it starts is no answer: the bound still counts from the request.
      port.emit("starting", livingRoom)
      clock.advance(bound / 2 - 1)
      let before = hub.snapshot.phase
      clock.advance(1)
      let state = hub.snapshot
      check(
        "aConnectionWithNoAnswerIsGivenUpWithItsCause",
        before == .connecting && port.disconnects == [true] && state.phase == .none
          && state.error == RemoteTargetHub.connectTimedOut && state.failedTarget == cast(livingRoom)
          && listener.targets.map(\.phase) == [.connecting, .none]
      )
    }

    // The bench case: the switch ended the session it left, and the TV it went to never answered.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom], endsOnDisconnect: true)
      let hub = connectedHub(port)
      let clock = Clock()
      hub.schedule = clock.schedule
      _ = hub.connect(deviceId: bedroom.id)
      port.emit("ended", livingRoom, error: "com.google.GCKError 5")
      let before = hub.snapshot.phase
      clock.advance(bound)
      let state = hub.snapshot
      check(
        "aSwitchWithNoAnswerAfterTheOldEndIsGivenUp",
        before == .connecting && port.disconnects == [true] && state.phase == .none
          && state.error == RemoteTargetHub.connectTimedOut && state.failedTarget == cast(bedroom)
      )
    }

    // A session the SDK already holds ends in its own time, or not at all: the hub says no TV only once that end came.
    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = RemoteTargetHub()
      hub.install(port)
      let clock = Clock()
      hub.schedule = clock.schedule
      _ = hub.connect(deviceId: livingRoom.id)
      clock.advance(bound)
      let state = hub.snapshot
      port.emit("ended", livingRoom)
      check(
        "aGiveUpThePortDoesNotEndAtOnceFollowsThePort",
        port.disconnects == [true] && state.phase == .connecting && state.error == nil && hub.snapshot.phase == .none
      )
    }

    // Each request gets the whole bound: a TV asked while another still connects is not cut short by the first's.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom], endsOnDisconnect: true)
      let hub = RemoteTargetHub()
      hub.install(port)
      let clock = Clock()
      hub.schedule = clock.schedule
      _ = hub.connect(deviceId: livingRoom.id)
      clock.advance(bound - 5_000)
      _ = hub.connect(deviceId: bedroom.id)
      clock.advance(bound - 1)
      let before = port.disconnects
      clock.advance(1)
      check(
        "aRequestWhileAnotherConnectsRestartsTheBound",
        before.isEmpty && port.disconnects == [true] && hub.snapshot.phase == .none
      )
    }

    do {
      let port = FakeTargetPort(known: [livingRoom], endsOnDisconnect: true)
      let hub = RemoteTargetHub()
      hub.install(port)
      let clock = Clock()
      hub.schedule = clock.schedule
      _ = hub.connect(deviceId: livingRoom.id)
      clock.advance(bound - 1)
      port.emit("started", livingRoom)
      clock.advance(bound)
      check(
        "aSlowConnectionThatComesInTimeIsLeftAlone",
        port.disconnects.isEmpty && hub.snapshot.phase == .connected
      )
    }

    // A suspended session is the SDK's to bring back or end: it ends one itself 26 to 28 s after a TV is unplugged.
    do {
      let port = FakeTargetPort(known: [livingRoom], endsOnDisconnect: true)
      let hub = connectedHub(port)
      let clock = Clock()
      hub.schedule = clock.schedule
      port.emit("suspended", livingRoom)
      clock.advance(bound * 2)
      check("aSessionReconnectingIsLeftToTheSdk", port.disconnects.isEmpty && hub.snapshot.reconnecting)
    }

    do {
      let hub = RemoteTargetHub()
      hub.install(FakeTargetPort(atStart: [("resumed", livingRoom, nil)]))
      check(
        "aSessionAlreadyRunningAtInstallIsConnected",
        hub.snapshot.phase == .connected && hub.snapshot.target == cast(livingRoom)
      )
    }

    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort(known: [livingRoom])
      hub.install(port)
      let listener = Recording()
      _ = hub.addListener(listener)
      let accepted = hub.connect(deviceId: "missing")
      check(
        "anUnknownDeviceIsRefusedWithoutAStateChange",
        !accepted && port.connects.isEmpty && listener.targets.isEmpty && hub.snapshot == .none
      )
    }

    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      hub.install(port)
      let listener = Recording()
      var askedBeforeTheAnnounce: [Int] = []
      listener.onTarget = { _ in askedBeforeTheAnnounce.append(port.connects.count) }
      _ = hub.addListener(listener)
      let accepted = hub.connect(deviceId: bedroom.id)
      check(
        "connectingAKnownDeviceAnnouncesItThenAsksThePort",
        accepted && listener.targets == [state(.connecting, cast(bedroom))] && askedBeforeTheAnnounce == [0]
          && port.connects == [bedroom]
      )
    }

    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      let accepted = hub.connect(deviceId: bedroom.id)
      check(
        "anotherDeviceWhileConnectedGoesToThePortAndTheSdkEventsFollow",
        accepted && port.connects == [bedroom] && hub.snapshot.target == cast(livingRoom)
      )
    }

    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      let accepted = hub.connect(deviceId: livingRoom.id)
      check("theDeviceAlreadyConnectedAsksNothing", accepted && port.connects.isEmpty)
    }

    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      hub.setVolume(-0.2)
      hub.setVolume(1.4)
      hub.setMuted(true)
      check("theHubBoundsTheLevelItSends", port.volumes == [0.0, 1.0] && port.mutes == [true])
    }

    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = RemoteTargetHub()
      hub.install(port)
      hub.setVolume(0.5)
      hub.setMuted(true)
      check("aVolumeAskedWithNoTargetReachesNoPort", port.volumes.isEmpty && port.mutes.isEmpty)
    }

    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      port.events?.volumeChanged(level: 0.3, muted: true)
      check("aVolumeThePortReportsIsPublished", hub.snapshot.volume == 0.3 && hub.snapshot.muted)
    }

    // The module tells JS the end came from a disconnect that asked to keep the receiver: whether the TV still
    // plays depends on who launched it, so the stop reporter checks before it reports.
    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      hub.disconnect(stopPlayback: false)
      port.emit("ending", livingRoom)
      port.emit("ended", livingRoom)
      check("aDisconnectWithoutStopMarksTheEnd", port.disconnects == [false] && hub.disconnectedWithoutStop)
    }

    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      hub.disconnect(stopPlayback: false)
      port.emit("ended", livingRoom)
      _ = hub.connect(deviceId: livingRoom.id)
      let afterConnect = hub.disconnectedWithoutStop
      hub.disconnect(stopPlayback: false)
      port.emit("ended", livingRoom)
      // A session the SDK's own dialog starts clears it too.
      port.emit("starting", livingRoom)
      check("theNextConnectClearsTheMark", !afterConnect && !hub.disconnectedWithoutStop)
    }

    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      hub.disconnect(stopPlayback: true)
      port.emit("ended", livingRoom)
      check("aStopLeavesNoMark", !hub.disconnectedWithoutStop)
    }

    // A disconnect the SDK refused, or a session that came back, is no end of that disconnect any more.
    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      hub.disconnect(stopPlayback: false)
      port.emit("endRefused", livingRoom, error: "kept")
      let afterTheRefusal = hub.disconnectedWithoutStop
      hub.disconnect(stopPlayback: false)
      port.emit("suspended", livingRoom)
      port.emit("resumed", livingRoom)
      check("aKeptOrResumedSessionClearsTheMark", !afterTheRefusal && !hub.disconnectedWithoutStop)
    }

    // A connection back before the end that disconnect asked for: that end still carries the mark, since the receiver
    // may still play the session; the connection after it clears it.
    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      hub.disconnect(stopPlayback: false)
      _ = hub.connect(deviceId: livingRoom.id)
      port.emit("ended", livingRoom)
      let atTheEnd = hub.disconnectedWithoutStop
      _ = hub.connect(deviceId: livingRoom.id)
      check("aConnectionBeforeTheEndLeavesTheMarkToThatEnd", atTheEnd && !hub.disconnectedWithoutStop)
    }

    // A connection to another receiver before that end: the port ends the session with a stop on its way to it, and
    // that end still carried the mark.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      hub.disconnect(stopPlayback: false)
      _ = hub.connect(deviceId: bedroom.id)
      port.emit("ended", livingRoom)
      check("aConnectionToAnotherReceiverBeforeTheEndClearsTheMark", !hub.disconnectedWithoutStop)
    }

    // The Android SDK selects the asked route back; the iOS port starts it once its session has ended.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      _ = hub.connect(deviceId: bedroom.id)
      let accepted = hub.connect(deviceId: livingRoom.id)
      check("askingTheConnectedReceiverAgainDuringASwitchReachesThePort", accepted && port.connects == [bedroom, livingRoom])
    }

    // A suspended session asked for again: the hub took it for the session already there, so the port never heard
    // the retry, and its restart of a lost session never came while the SDK kept that session for minutes.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      port.emit("suspended", livingRoom)
      let reconnecting = hub.snapshot.reconnecting
      let accepted = hub.connect(deviceId: livingRoom.id)
      check("askingAReconnectingReceiverAgainReachesThePort", reconnecting && accepted && port.connects == [livingRoom])
    }

    do {
      let hub = RemoteTargetHub()
      let first = FakeTargetPort()
      hub.install(first)
      first.discover([livingRoom])
      let heard = Recording()
      let remove = hub.addListener(heard)
      hub.install(FakeTargetPort())
      remove()
      check("aReplacedPortForgetsTheOldPortsDevices", hub.devices.isEmpty && heard.deviceLists == [[]])
    }

    // What a device does on a switch (Android, status 2155 on the old session): no none in between.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      let listener = Recording()
      _ = hub.addListener(listener)
      let accepted = hub.connect(deviceId: bedroom.id)
      port.emit("ending", livingRoom)
      port.emit("ended", livingRoom, error: "Cast session status code 2155 (2155)")
      port.emit("starting", bedroom)
      port.emit("started", bedroom)
      check(
        "aSwitchPublishesNoNoneBetweenTheReceivers",
        accepted && listener.targets.map(\.phase) == [.ending, .connecting, .connected]
          && listener.targets.allSatisfy { $0.error == nil }
      )
    }

    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      _ = hub.connect(deviceId: bedroom.id)
      hub.disconnect(stopPlayback: true)
      port.emit("ended", livingRoom)
      check("aDisconnectDuringASwitchEndsForGoodThroughTheHub", hub.snapshot == .none)
    }

    // Focus 4 on the order nothing guarantees: the old session's end lands after the new one started.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      let listener = Recording()
      _ = hub.addListener(listener)
      port.emit("ending", livingRoom)
      port.emit("starting", bedroom)
      port.emit("ended", livingRoom)
      port.emit("started", bedroom)
      check(
        "aSwitchWhoseOldEndArrivesLateLandsOnTheNewDevice",
        listener.targets.map(\.phase) == [.ending, .connecting, .connected]
          && listener.targets.map(\.target) == [cast(livingRoom), cast(bedroom), cast(bedroom)]
      )
    }

    // Later still, the old end after the new receiver is up: it stays connected, and nothing more is published.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      let listener = Recording()
      _ = hub.addListener(listener)
      port.emit("ending", livingRoom)
      port.emit("starting", bedroom)
      port.emit("started", bedroom)
      port.emit("ended", livingRoom)
      check(
        "aSwitchWhoseOldEndArrivesAfterTheNewStartStaysOnTheNewDevice",
        listener.targets.map(\.phase) == [.ending, .connecting, .connected]
          && listener.targets.map(\.target) == [cast(livingRoom), cast(bedroom), cast(bedroom)]
          && hub.snapshot.phase == .connected && hub.snapshot.target == cast(bedroom)
      )
    }

    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort()
      hub.install(port)
      let listener = Recording()
      _ = hub.addListener(listener)
      port.emit("starting", livingRoom)
      port.emit("starting", livingRoom)
      check("onlyChangesReachTheListeners", listener.targets.count == 1)
    }

    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort()
      hub.install(port)
      let listener = Recording()
      _ = hub.addListener(listener)
      port.discover([livingRoom, bedroom])
      port.discover([livingRoom, bedroom])
      check(
        "devicesFollowThePort",
        hub.devices == [livingRoom, bedroom] && listener.deviceLists == [[livingRoom, bedroom]]
      )
    }

    do {
      let hub = RemoteTargetHub()
      hub.install(FakeTargetPort(known: [livingRoom]))
      check("noDeviceIsListedBeforeDiscovery", hub.devices.isEmpty)
    }

    // A Stop's wait on the receiver: JS hears which receiver's stop to look for on the server, and tells it back.
    do {
      let port = FakeTargetPort()
      let hub = connectedHub(port)
      let heard = Recording()
      let remove = hub.addListener(heard)
      port.events?.receiverStopping(livingRoom)
      hub.receiverStopReported(deviceId: livingRoom.id)
      check("aReceiverStopGoesBothWaysThroughTheHub", heard.stopping == [livingRoom] && port.stopReports == [livingRoom.id])
      remove()
    }

    // A port the hub replaced has no wait the module could be told about.
    do {
      let first = FakeTargetPort()
      let hub = connectedHub(first)
      let heard = Recording()
      let remove = hub.addListener(heard)
      let stale = first.events
      hub.install(FakeTargetPort())
      stale?.receiverStopping(livingRoom)
      check("aReplacedPortsReceiverStopIsNotHeard", heard.stopping.isEmpty)
      remove()
    }

    do {
      let port = FakeTargetPort(known: [livingRoom])
      let hub = connectedHub(port)
      hub.disconnect(stopPlayback: true)
      check(
        "disconnectGoesToThePortAndWaitsForItsEvents",
        port.disconnects == [true] && hub.snapshot.phase == .connected
      )
    }

    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort()
      hub.install(port)
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      let started = port.discovering
      hub.stopDiscovery(owner: RemoteTargetHub.appDiscovery)
      check("discoveryGoesToThePort", started && !port.discovering)
    }

    // The probe used to stop the discovery the header's Cast button had started, and nothing started it again.
    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort()
      hub.install(port)
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      hub.startDiscovery(owner: RemoteTargetHub.probeDiscovery)
      hub.stopDiscovery(owner: RemoteTargetHub.probeDiscovery)
      let kept = port.discovering
      hub.stopDiscovery(owner: RemoteTargetHub.appDiscovery)
      check("aStopFromOneOwnerKeepsAnotherOwnersDiscovery", kept && !port.discovering)
    }

    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort()
      hub.install(port)
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      hub.stopDiscovery(owner: RemoteTargetHub.appDiscovery)
      check("anOwnerAskingTwiceStopsOnce", !port.discovering)
    }

    do {
      let hub = RemoteTargetHub()
      hub.install(FakeTargetPort())
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      let next = FakeTargetPort()
      hub.install(next)
      check("aNewPortRunsTheDiscoveryStillAsked", next.discovering)
    }

    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort()
      hub.install(port)
      let listener = Recording()
      let remove = hub.addListener(listener)
      remove()
      port.emit("started", livingRoom)
      check("aRemovedListenerHearsNothing", listener.targets.isEmpty)
    }

    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort()
      hub.install(port)
      hub.install(port)
      check("theSamePortInstalledTwiceStartsOnce", port.starts == 1)
    }

    do {
      let first = FakeTargetPort(atStart: [("started", livingRoom, nil)])
      let second = FakeTargetPort()
      let hub = RemoteTargetHub()
      hub.install(first)
      let listener = Recording()
      _ = hub.addListener(listener)
      let stale = first.events
      hub.install(second)
      stale?.sessionEvent("started", device: bedroom, error: nil)
      check(
        "aNewPortReplacesTheOldOneAndItsTarget",
        first.stopped && second.starts == 1 && hub.snapshot == .none && listener.targets == [.none]
      )
    }

    // iOS only: the hub holds its listeners weakly, like the receiver hub.
    do {
      let hub = RemoteTargetHub()
      let port = FakeTargetPort()
      hub.install(port)
      weak var released: Recording?
      do {
        let listener = Recording()
        released = listener
        _ = hub.addListener(listener)
      }
      port.emit("started", livingRoom)
      check("aReleasedListenerIsLetGo", released == nil && hub.snapshot.phase == .connected)
    }
  }

  final class PortEventsRecording: TargetPortEvents {
    var sessions: [String] = []
    var deviceLists: [[TargetDevice]] = []
    var volumes: [String] = []
    var codes: [Int?] = []
    var stopping: [TargetDevice] = []

    func receiverStopping(_ device: TargetDevice) { stopping.append(device) }

    func sessionEvent(_ event: String, device: TargetDevice?, error: String?) {
      sessions.append(event + " " + (device?.id ?? "nil") + " " + (error ?? "nil"))
    }

    func sessionEvent(_ event: String, device: TargetDevice?, error: String?, code: Int?) {
      sessionEvent(event, device: device, error: error)
      codes.append(code)
    }

    func volumeChanged(level: Double, muted: Bool) { volumes.append("\(level) \(muted)") }

    func devicesChanged(_ devices: [TargetDevice]) { deviceLists.append(devices) }
  }

  /// Stands in for the discovery and session managers behind GoogleCastTargetPort.
  final class Sdk {
    var receivers: [TargetDevice] = []
    var running: RunningTargetSession?
    var sessionStarts = true
    var endAccepted = true
    var started: [TargetDevice] = []
    var ended: [Bool] = []
    var sessionWatches: [((String, TargetDevice?, String?, Int?) -> Void)?] = []
    var deviceWatches: [(() -> Void)?] = []
    var discovery: [Bool] = []
    var volume: (Double, Bool)?
    var volumesSet: [Double] = []
    var mutesSet: [Bool] = []
    var volumeWatches: [((Double, Bool) -> Void)?] = []
    let clock = Clock()
    // The receiver plays media a Stop has to stop first, and what the port asked of the SDK, in order.
    var playing = false
    var asked: [String] = []

    // The port holds the fake, not the other way round: a test may drop the fake and keep the port.
    func port() -> GoogleCastTargetPort {
      let sdk = self
      return GoogleCastTargetPort(
        routes: {
          sdk.receivers.map { device in
            CastTargetRoute(device: device) {
              sdk.started.append(device)
              return sdk.sessionStarts
            }
          }
        },
        runningSession: { sdk.running },
        endSession: {
          sdk.ended.append($0)
          sdk.asked.append("end \($0)")
          return sdk.endAccepted
        },
        stopMedia: {
          if sdk.playing { sdk.asked.append("stop media") }
          return sdk.playing
        },
        watchSessions: { sdk.sessionWatches.append($0) },
        watchDevices: { sdk.deviceWatches.append($0) },
        discovery: { sdk.discovery.append($0) },
        sessionVolume: { sdk.volume },
        setSessionVolume: { sdk.volumesSet.append($0) },
        setSessionMuted: { sdk.mutesSet.append($0) },
        watchVolume: { sdk.volumeWatches.append($0) },
        schedule: sdk.clock.schedule
      )
    }
  }

  // The SDK half of the hub's port, with the SDK calls as closures: the same cases as
  // GoogleCastTargetPortTest.kt, plus the two the iOS SDK adds (the device list it keeps, and a
  // session it refuses to start).
  static func portCases() {
    let chromecast = TargetDevice(id: "device-a", name: "Living room", model: "Chromecast")
    let streamer = TargetDevice(id: "device-b", name: "Bedroom", model: "Google TV Streamer")

    // Asked back while the combined port ended its session, the SDK's list missing it: the start waits for it.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.connectAfterEnd(chromecast)
      let whileMissing = sdk.started
      sdk.receivers = [chromecast]
      sdk.deviceWatches.last??()
      check("aReceiverAskedAfterAnEndStartsOnceItShows", whileMissing.isEmpty && sdk.started == [chromecast])
    }

    // The virtual clock runs each timer at its own deadline, earliest first and in order at a tie: one advance does
    // what its steps would.
    do {
      let clock = Clock()
      var ran: [String] = []
      _ = clock.schedule(20) { ran.append("20") }
      _ = clock.schedule(10) {
        ran.append("10")
        _ = clock.schedule(5) { ran.append("15") }
      }
      _ = clock.schedule(10) { ran.append("10 too") }
      let cancel = clock.schedule(1) { ran.append("cancelled") }
      cancel()
      clock.advance(20)
      _ = clock.schedule(5) { ran.append("25") }
      clock.advance(5)
      check("theClockRunsTimersByDeadline", ran == ["10", "10 too", "15", "20", "25"])
    }

    check(
      "aDeviceKeepsTheRecordDiscoveryPublishes",
      value(chromecast.toDictionary(), "deviceId") as? String == "device-a"
        && value(chromecast.toDictionary(), "friendlyName") as? String == "Living room"
        && value(chromecast.toDictionary(), "modelName") as? String == "Chromecast"
        && livingRoom.toDictionary().keys.contains("modelName") && value(livingRoom.toDictionary(), "modelName") == nil
    )

    do {
      let sdk = Sdk()
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let events = PortEventsRecording()
      sdk.port().start(events: events)
      check("aSessionRunningAtStartIsReportedAsResumed", events.sessions == ["resumed device-a nil"])
    }

    do {
      let sdk = Sdk()
      sdk.running = RunningTargetSession(device: chromecast, connected: false)
      let events = PortEventsRecording()
      sdk.port().start(events: events)
      check("aSessionStillConnectingAtStartIsReportedAsResuming", events.sessions == ["resuming device-a nil"])
    }

    do {
      let events = PortEventsRecording()
      Sdk().port().start(events: events)
      check("noSessionAtStartReportsNothing", events.sessions.isEmpty)
    }

    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      sdk.sessionWatches.last??("ending", chromecast, nil, nil)
      check("theSdkSessionCallbacksReachTheHub", sdk.sessionWatches.count == 1 && events.sessions == ["ending device-a nil"])
    }

    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast, streamer]
      let port = sdk.port()
      port.start(events: PortEventsRecording())
      port.connect(streamer)
      check("connectSelectsTheRouteOfThatDevice", sdk.started == [streamer])
    }

    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.connect(chromecast)
      check(
        "aDeviceNoLongerRoutedEndsInStartFailed",
        sdk.started.isEmpty && events.sessions == ["startFailed device-a " + GoogleCastTargetPort.receiverGone]
      )
    }

    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      sdk.sessionStarts = false
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.connect(chromecast)
      check(
        "aSessionTheSdkWillNotStartEndsInStartFailed",
        sdk.started == [chromecast] && events.sessions == ["startFailed device-a " + GoogleCastTargetPort.startRefused]
      )
    }

    do {
      let sdk = Sdk()
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.disconnect(stopPlayback: true)
      check("disconnectEndsTheRunningSession", sdk.ended == [true] && events.sessions == ["resumed device-a nil"])
    }

    // A session up whose receiver plays something.
    func playing(_ sdk: Sdk, _ events: PortEventsRecording) -> GoogleCastTargetPort {
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.playing = true
      let port = sdk.port()
      port.start(events: events)
      return port
    }
    let stopWait = RemoteTargetConstants.receiverStopWaitMs

    // On the Google TV Streamer the receiver's page goes 10 to 20 ms after its app is closed, before the stop it
    // reports can leave (bench, 15/12): the Stop stops the media first, and closes the app once the server has the
    // receiver's stop, which JS reads there.
    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      let beforeTheReport = sdk.asked
      port.receiverStopReported(deviceId: chromecast.id)
      check(
        "aStopStopsTheMediaBeforeItClosesTheReceiverApp",
        beforeTheReport == ["stop media"] && sdk.asked == ["stop media", "end true"]
      )
    }

    // The receiver app closes from the Stop on: the hub reads the session as ending, not as one a play could go to,
    // and hears which receiver's stop to look for.
    do {
      let events = PortEventsRecording()
      let port = playing(Sdk(), events)
      port.disconnect(stopPlayback: true)
      check(
        "aStopTellsTheHubTheSessionIsEnding",
        events.sessions == ["resumed device-a nil", "ending device-a nil"] && events.stopping == [chromecast]
      )
    }

    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      port.receiverStopReported(deviceId: streamer.id)
      check("aStopReportedForAnotherReceiverLeavesTheWaitAlone", sdk.asked == ["stop media"])
    }

    // A stop reported with no Stop waiting (one the SDK ended at once, a late report) ends nothing.
    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.receiverStopReported(deviceId: chromecast.id)
      check("aStopReportedWithoutAWaitEndsNothing", sdk.asked.isEmpty)
    }

    // A receiver that says nothing (another receiver app, a slow network) still has its app closed.
    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      sdk.clock.advance(stopWait - 1)
      let beforeTheEnd = sdk.ended
      sdk.clock.advance(1)
      check(
        "aStopClosesTheReceiverAppOnceItsWaitIsOver",
        beforeTheEnd.isEmpty && sdk.ended == [true]
      )
    }

    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      port.disconnect(stopPlayback: true)
      port.receiverStopReported(deviceId: chromecast.id)
      sdk.clock.advance(stopWait)
      port.receiverStopReported(deviceId: chromecast.id)
      check("aStopEndsTheSessionOnceWhateverComesLate", sdk.asked == ["stop media", "end true"])
    }

    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: false)
      check("aDisconnectWithoutStopLeavesTheMediaPlaying", sdk.asked == ["end false"])
    }

    // The TV closed the app itself meanwhile (its own remote, another phone): there is nothing left to end.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = playing(sdk, events)
      port.disconnect(stopPlayback: true)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      port.receiverStopReported(deviceId: chromecast.id)
      sdk.clock.advance(stopWait)
      check(
        "aSessionThatEndsDuringTheWaitIsLeftAlone",
        sdk.ended.isEmpty
          && events.sessions == ["resumed device-a nil", "ending device-a nil", "ended device-a nil"]
      )
    }

    // Lost during the wait, the session gets its stop once it is back, as a Stop asked while it is lost.
    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      sdk.running = RunningTargetSession(device: chromecast, connected: false, suspended: true)
      sdk.sessionWatches.last??("suspended", chromecast, nil, nil)
      sdk.clock.advance(stopWait)
      let whileLost = sdk.ended
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
      check("aSessionLostDuringTheWaitIsStoppedOnceItIsBack", whileLost.isEmpty && sdk.ended == [true])
    }

    // Lost and back within the wait, the session is still the one the Stop ends: told it was connected again, the hub
    // took a play for a receiver about to close.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.playing = true
      let hub = RemoteTargetHub()
      hub.install(sdk.port())
      hub.disconnect(stopPlayback: true)
      var phases = [hub.snapshot.phase]
      sdk.running = RunningTargetSession(device: chromecast, connected: false, suspended: true)
      for event in ["suspended", "resuming"] {
        sdk.sessionWatches.last??(event, chromecast, nil, nil)
        phases.append(hub.snapshot.phase)
      }
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
      phases.append(hub.snapshot.phase)
      hub.receiverStopReported(deviceId: chromecast.id)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        "aSessionLostAndBackDuringTheWaitStaysEnding",
        phases == [.ending, .ending, .ending, .ending] && sdk.asked == ["stop media", "end true"]
          && hub.snapshot.phase == .none
      )
    }

    // Still lost at the end of the wait, it ends for the hub as a Stop asked while it is lost does.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = playing(sdk, events)
      port.disconnect(stopPlayback: true)
      sdk.running = RunningTargetSession(device: chromecast, connected: false, suspended: true)
      sdk.sessionWatches.last??("suspended", chromecast, nil, nil)
      sdk.clock.advance(stopWait)
      check(
        "aSessionStillLostAtTheEndOfTheWaitEndsForTheHub",
        events.sessions == ["resumed device-a nil", "ending device-a nil", "ended device-a nil"]
      )
    }

    // Asked again while it is lost, the wait is over: the hub hears the session is reconnecting, as it is.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.playing = true
      let hub = RemoteTargetHub()
      hub.install(sdk.port())
      hub.disconnect(stopPlayback: true)
      sdk.running = RunningTargetSession(device: chromecast, connected: false, suspended: true)
      sdk.sessionWatches.last??("suspended", chromecast, nil, nil)
      _ = hub.connect(deviceId: chromecast.id)
      let lost = hub.snapshot
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
      check(
        "aReceiverAskedAgainWhileItsSessionIsLostReadsReconnecting",
        lost.phase == .connecting && lost.reconnecting && hub.snapshot.phase == .connected && sdk.asked == ["stop media"]
      )
    }

    // The SDK already brings that session back when the receiver is asked again: it reads reconnecting all the same.
    do {
      let sdk = Sdk()
      let hub = RemoteTargetHub()
      hub.install(playing(sdk, PortEventsRecording()))
      hub.disconnect(stopPlayback: true)
      sdk.running = RunningTargetSession(device: chromecast, connected: false, suspended: true)
      sdk.sessionWatches.last??("suspended", chromecast, nil, nil)
      sdk.running = RunningTargetSession(device: chromecast, connected: false)
      sdk.sessionWatches.last??("resuming", chromecast, nil, nil)
      _ = hub.connect(deviceId: chromecast.id)
      let resuming = hub.snapshot
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
      check(
        "aReceiverAskedAgainWhileItsSessionComesBackReadsReconnecting",
        resuming.phase == .connecting && resuming.reconnecting && hub.snapshot.phase == .connected
          && sdk.asked == ["stop media"]
      )
    }

    // Another receiver asked during the wait: the session ends now, with the stop, and that receiver starts once the
    // end has come, as for any switch.
    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      port.connect(streamer)
      let endedAtTheConnect = sdk.ended
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      sdk.clock.advance(stopWait)
      check(
        "anotherReceiverAskedDuringTheWaitStartsOnceTheSessionEnded",
        endedAtTheConnect == [true] && sdk.ended == [true] && sdk.started == [streamer]
      )
    }

    // The same receiver asked again during the wait: its session ends now, and it starts again once that end has
    // come, as for a switch back.
    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      port.connect(chromecast)
      let endedAtTheConnect = sdk.ended
      let startedAtTheConnect = sdk.started
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      sdk.clock.advance(stopWait)
      check(
        "theSameReceiverAskedDuringTheWaitComesBackOnceItsSessionEnded",
        endedAtTheConnect == [true] && startedAtTheConnect.isEmpty && sdk.ended == [true]
          && sdk.started == [chromecast]
      )
    }

    // The SDK can refuse the end the wait led to: the hub follows the session it kept, and a Stop can be asked again.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.playing = true
      sdk.endAccepted = false
      let hub = RemoteTargetHub()
      hub.install(sdk.port())
      hub.disconnect(stopPlayback: true)
      let waiting = hub.snapshot.phase
      sdk.clock.advance(stopWait)
      let kept = hub.snapshot
      sdk.endAccepted = true
      hub.disconnect(stopPlayback: true)
      hub.receiverStopReported(deviceId: chromecast.id)
      check(
        "aStopTheSdkRefusesAfterItsWaitCanBeAskedAgain",
        waiting == .ending && kept.phase == .connected && kept.error == GoogleCastTargetPort.disconnectRefused
          && sdk.asked == ["stop media", "end true", "stop media", "end true"]
      )
    }

    // The SDK can refuse that end too, or never give it: the session is still there, and so is its receiver.
    for accepted in [false, true] {
      let sdk = Sdk()
      sdk.endAccepted = accepted
      let hub = RemoteTargetHub()
      hub.install(playing(sdk, PortEventsRecording()))
      hub.disconnect(stopPlayback: true)
      _ = hub.connect(deviceId: chromecast.id)
      if accepted {
        sdk.sessionWatches.last??("ending", chromecast, nil, nil)
        sdk.clock.advance(RemoteTargetConstants.sessionEndWaitMs)
      }
      let kept = hub.snapshot
      sdk.endAccepted = true
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        accepted
          ? "aReceiverAskedAgainWhoseSessionNeverEndsIsKept" : "aReceiverAskedAgainWhoseEndTheSdkRefusesIsKept",
        kept.phase == .connected && kept.target?.id == chromecast.id
          && kept.error == (accepted ? GoogleCastTargetPort.endNeverCame : GoogleCastTargetPort.endRefused)
          && hub.snapshot.phase == .none && sdk.started.isEmpty
      )
    }

    // Another receiver asked instead: its start fails on that same refusal, and the first one stays, as before.
    do {
      let sdk = Sdk()
      sdk.endAccepted = false
      let hub = RemoteTargetHub()
      hub.install(playing(sdk, PortEventsRecording()))
      hub.disconnect(stopPlayback: true)
      _ = hub.connect(deviceId: streamer.id)
      check(
        "anotherReceiverAskedWhoseSwitchTheSdkRefusesLeavesTheFirst",
        hub.snapshot.phase == .connected && hub.snapshot.target?.id == chromecast.id
          && hub.snapshot.failedTarget?.id == streamer.id && hub.snapshot.error == GoogleCastTargetPort.endRefused
      )
    }

    // A port let go during the wait (another one installed) still closes the receiver app it was asked to close.
    do {
      let sdk = Sdk()
      let port = playing(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      port.stop()
      sdk.clock.advance(stopWait)
      check(
        "aPortStoppedDuringTheWaitClosesTheReceiverAppAtOnce",
        sdk.asked == ["stop media", "end true"]
      )
    }

    // A launch on its way to the living room: the SDK's session still starting.
    func launching(_ sdk: Sdk, _ events: PortEventsRecording) -> GoogleCastTargetPort {
      sdk.receivers = [chromecast, streamer]
      let port = sdk.port()
      port.start(events: events)
      port.connect(chromecast)
      sdk.running = RunningTargetSession(device: chromecast, connected: false)
      sdk.sessionWatches.last??("starting", chromecast, nil, nil)
      return port
    }

    // A Stop while the session is suspended reaches no receiver: asked of the SDK then, it was lost and the TV went
    // on playing, and the app could not connect to that TV again (iPhone, Wi-Fi cut, 14/11). It is sent once the
    // session is back.
    do {
      let sdk = Sdk()
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      sdk.running = RunningTargetSession(device: chromecast, connected: false)
      sdk.sessionWatches.last??("suspended", chromecast, nil, nil)
      port.disconnect(stopPlayback: true)
      let whileSuspended = sdk.ended
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
      check(
        "aStopWhileSuspendedReachesTheReceiverOnceItIsBack",
        whileSuspended.isEmpty && sdk.ended == [true]
          && events.sessions == ["resumed device-a nil", "suspended device-a nil", "ended device-a nil"]
      )
    }

    // A Cancel while the receiver app launches: ending a session still starting lets the launch go on, and the app
    // stays open on the TV (bench, 04/11, Android). The session is ended once it is up, which closes the app.
    do {
      let sdk = Sdk()
      let port = launching(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: true)
      let atTheCancel = sdk.ended
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      check("aCancelBeforeTheSessionIsUpStopsTheReceiverOnceItIs", atTheCancel.isEmpty && sdk.ended == [true])
    }

    // The hub hears the end at once: the rest of that session is the port's own.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = launching(sdk, events)
      port.disconnect(stopPlayback: true)
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      sdk.sessionWatches.last??("ending", chromecast, nil, nil)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        "theCancelledLaunchNeverReachesTheHub",
        events.sessions == ["starting device-a nil", "ended device-a nil"] && sdk.ended == [true]
      )
    }

    do {
      let sdk = Sdk()
      let port = launching(sdk, PortEventsRecording())
      port.disconnect(stopPlayback: false)
      let atTheCancel = sdk.ended
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      check("aCancelWithoutStopEndsTheSessionWithoutStop", atTheCancel.isEmpty && sdk.ended == [false])
    }

    // endSessionAndStopCasting answering NO once the session is up keeps it: the hub follows it again, so the Stop can
    // be asked again from there, instead of a session on the TV the app no longer shows.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = launching(sdk, events)
      port.disconnect(stopPlayback: true)
      sdk.endAccepted = false
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      sdk.sessionWatches.last??("ending", chromecast, nil, nil)
      check(
        "aStopTheSdkRefusesOnceTheSessionIsUpGivesItBackToTheHub",
        sdk.ended == [true]
          && events.sessions == [
            "starting device-a nil", "ended device-a nil", "started device-a nil", "ending device-a nil",
          ]
      )
    }

    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = launching(sdk, events)
      port.disconnect(stopPlayback: true)
      sdk.running = nil
      sdk.sessionWatches.last??("startFailed", chromecast, "Cast session status code 2005 (2005)", 2005)
      // A later session on that receiver, from the SDK's own dialog say, is the hub's again, and it stays.
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      check(
        "aCancelledLaunchThatFailsLeavesNothingBehind",
        sdk.ended.isEmpty
          && events.sessions == ["starting device-a nil", "ended device-a nil", "started device-a nil"]
      )
    }

    // Asked again before it was up, the session goes on: the hub follows it again and nothing stops it. This is the
    // row that did nothing after the lost Stop (iPhone, 14/11).
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = launching(sdk, events)
      port.disconnect(stopPlayback: true)
      port.connect(chromecast)
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      check(
        "aConnectionBackBeforeTheLaunchIsUpKeepsIt",
        sdk.ended.isEmpty && events.sessions.last == "started device-a nil"
      )
    }

    // A switch away from that cancelled launch, whose end the SDK takes and never brings: the Stop asked at the Cancel
    // is due again and goes once the session is up, instead of a session the hub no longer shows playing on.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = launching(sdk, events)
      port.disconnect(stopPlayback: false)
      port.connect(streamer)
      sdk.clock.advance(RemoteTargetConstants.sessionEndWaitMs)
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      check(
        "aCancelledLaunchWhoseSwitchEndNeverComesIsEndedOnceUp",
        sdk.ended == [true, false]
          && events.sessions == [
            "starting device-a nil", "ended device-a nil", "startFailed device-b " + GoogleCastTargetPort.endNeverCame,
          ]
      )
    }

    // The living room's session lost and suspended, then a Disconnect on Reconnecting: the hub hears the end at once.
    func suspendedAfterADisconnect(_ sdk: Sdk, _ events: PortEventsRecording) -> GoogleCastTargetPort {
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let port = sdk.port()
      port.start(events: events)
      sdk.running = RunningTargetSession(device: chromecast, connected: false, suspended: true)
      sdk.sessionWatches.last??("suspended", chromecast, nil, nil)
      port.disconnect(stopPlayback: true)
      return port
    }
    let lostThenDisconnected = ["resumed device-a nil", "suspended device-a nil", "ended device-a nil"]

    // The SDK ends a session it lost 26 to 28 s after the suspension. Asked to end it before then, it reported the end
    // under way, suspended it again and never ended it: the row read Connecting for 5 min, the TV back (Chromecast
    // unplugged, 15/11). A connection back to that receiver lets the SDK end it, then starts the receiver anew.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = suspendedAfterADisconnect(sdk, events)
      sdk.clock.advance(8_000)
      port.connect(chromecast)
      let atTheConnect = (sdk.ended, sdk.started)
      sdk.clock.advance(18_000)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, "Network connection error", 1)
      sdk.running = RunningTargetSession(device: chromecast, connected: false)
      sdk.sessionWatches.last??("starting", chromecast, nil, nil)
      check(
        "aConnectionBackToALostSessionLetsTheSdkEndItFirst",
        atTheConnect.0.isEmpty && atTheConnect.1.isEmpty && sdk.ended.isEmpty && sdk.started == [chromecast]
          && events.sessions == lostThenDisconnected + ["starting device-a nil"]
      )
    }

    // After a receiver restart the SDK kept the lost session for minutes (bench, 15/11): once it had the time to end it
    // itself, the port asks the end, without the Stop the Disconnect asked, and starts the receiver at that end.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = suspendedAfterADisconnect(sdk, events)
      sdk.clock.advance(120_000)
      port.connect(chromecast)
      let atTheConnect = (sdk.ended, sdk.started)
      sdk.sessionWatches.last??("ending", chromecast, nil, nil)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        "aConnectionBackToASessionTheSdkKeepsEndsItThenStartsTheReceiver",
        atTheConnect.0 == [false] && atTheConnect.1.isEmpty && sdk.started == [chromecast]
          && events.sessions == lostThenDisconnected
      )
    }

    // The same before the SDK's time is up: the port waits it out, then asks.
    do {
      let sdk = Sdk()
      let port = suspendedAfterADisconnect(sdk, PortEventsRecording())
      port.connect(chromecast)
      sdk.clock.advance(RemoteTargetConstants.suspendedOwnEndMs - 1)
      let beforeItsTime = sdk.ended
      sdk.clock.advance(1)
      check("aLostSessionIsEndedOnlyOnceTheSdkHadTheTimeToEndItself", beforeItsTime.isEmpty && sdk.ended == [false])
    }

    // An SDK that takes the end, suspends the session again and never ends it: the connection fails, as a lost one,
    // instead of Connecting for good.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = suspendedAfterADisconnect(sdk, events)
      port.connect(chromecast)
      sdk.clock.advance(RemoteTargetConstants.suspendedOwnEndMs)
      sdk.sessionWatches.last??("ending", chromecast, nil, nil)
      sdk.sessionWatches.last??("suspended", chromecast, nil, nil)
      let whileItHolds = events.sessions
      sdk.clock.advance(RemoteTargetConstants.sessionEndWaitMs)
      check(
        "aLostSessionTheSdkNeverEndsFailsTheConnectionBack",
        sdk.ended == [false] && sdk.started.isEmpty && whileItHolds == lostThenDisconnected
          && events.sessions == lostThenDisconnected + ["startFailed device-a " + GoogleCastTargetPort.endNeverCame]
      )
    }

    // The SDK resuming the lost session, the app back to the front: that session is the connection, nothing ends.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = suspendedAfterADisconnect(sdk, events)
      port.connect(chromecast)
      sdk.sessionWatches.last??("resuming", chromecast, nil, nil)
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
      sdk.clock.advance(RemoteTargetConstants.suspendedOwnEndMs + RemoteTargetConstants.sessionEndWaitMs)
      check(
        "aLostSessionTheSdkResumesIsTheConnectionBack",
        sdk.ended.isEmpty && sdk.started.isEmpty
          && events.sessions == lostThenDisconnected + ["resuming device-a nil", "resumed device-a nil"]
      )
    }

    // Back to the front, the SDK ended the lost session (GCKError 44) while its device list missed the receiver: the
    // start failed at once, "no longer on the network", and a second tap connected (iPhone, 15/11). The start waits
    // for the receiver to show again.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = suspendedAfterADisconnect(sdk, events)
      port.connect(chromecast)
      sdk.receivers = [streamer]
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, "SSL certificate is not trusted", 44)
      sdk.clock.advance(5_000)
      let whileMissing = (events.sessions, sdk.started)
      sdk.receivers = [chromecast, streamer]
      sdk.deviceWatches.last??()
      check(
        "aReceiverMissingAfterTheLostSessionEndsStartsOnceItShowsAgain",
        whileMissing.0 == lostThenDisconnected && whileMissing.1.isEmpty && sdk.started == [chromecast]
      )
    }

    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = suspendedAfterADisconnect(sdk, events)
      port.connect(chromecast)
      sdk.receivers = []
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, "Network connection error", 1)
      let atTheEnd = events.sessions
      sdk.clock.advance(RemoteTargetConstants.receiverBackWaitMs)
      check(
        "aReceiverThatDoesNotShowAgainFailsTheConnectionBack",
        atTheEnd == lostThenDisconnected && sdk.started.isEmpty
          && events.sessions == lostThenDisconnected + ["startFailed device-a " + GoogleCastTargetPort.receiverGone]
      )
    }

    // Another receiver asked over the lost session: the SDK ends that one first too, and the other starts at its end.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = suspendedAfterADisconnect(sdk, events)
      port.connect(streamer)
      let atTheConnect = sdk.ended
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, "Network connection error", 1)
      check(
        "aSwitchFromALostSessionLetsTheSdkEndItFirst",
        atTheConnect.isEmpty && sdk.ended.isEmpty && sdk.started == [streamer]
          && events.sessions == lostThenDisconnected
      )
    }

    // A session lost while the hub holds it, another receiver asked meanwhile, then the SDK resumes it before its own
    // end: the switch goes on as from a session that is up, bounded, instead of that receiver waiting for good.
    func lostWhileHeld(_ sdk: Sdk, _ events: PortEventsRecording) -> GoogleCastTargetPort {
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let port = sdk.port()
      port.start(events: events)
      sdk.running = RunningTargetSession(device: chromecast, connected: false, suspended: true)
      sdk.sessionWatches.last??("suspended", chromecast, nil, nil)
      return port
    }
    func resumed(_ sdk: Sdk) {
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
    }
    do {
      let sdk = Sdk()
      let port = lostWhileHeld(sdk, PortEventsRecording())
      port.connect(streamer)
      resumed(sdk)
      let atTheResume = (sdk.ended, sdk.started)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        "aLostSessionResumedWhileAnotherReceiverWaitsIsEndedForIt",
        atTheResume.0 == [true] && atTheResume.1.isEmpty && sdk.started == [streamer]
      )
    }
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = lostWhileHeld(sdk, events)
      port.connect(streamer)
      resumed(sdk)
      sdk.clock.advance(RemoteTargetConstants.sessionEndWaitMs)
      check(
        "aLostSessionResumedThatNeverEndsFailsTheSwitch",
        events.sessions.last == "startFailed device-b " + GoogleCastTargetPort.endNeverCame
      )
    }
    // The lost session's own receiver asked last: it stays, and a later switch ends it as usual.
    do {
      let sdk = Sdk()
      let port = lostWhileHeld(sdk, PortEventsRecording())
      port.connect(streamer)
      port.connect(chromecast)
      resumed(sdk)
      sdk.clock.advance(RemoteTargetConstants.suspendedOwnEndMs + RemoteTargetConstants.sessionEndWaitMs)
      let kept = sdk.ended
      port.connect(streamer)
      check("aLostSessionResumedAfterItsReceiverWasAskedLastIsKept", kept.isEmpty && sdk.ended == [true])
    }
    // The same, as the hub hears it: a wait armed by the request back failed it once the end wait ran out, though the
    // session was back and the SDK had longer to end it by itself.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = lostWhileHeld(sdk, events)
      port.connect(streamer)
      port.connect(chromecast)
      resumed(sdk)
      sdk.clock.advance(RemoteTargetConstants.sessionEndWaitMs)
      check(
        "aLostSessionResumedAfterItsReceiverWasAskedLastFailsNothing",
        !events.sessions.contains { $0.hasPrefix("startFailed") }
      )
    }
    // Its own receiver asked twice while the session is lost: the second request dropped the restart the first one
    // set, so the lost session's end reached the hub as a failure.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = lostWhileHeld(sdk, events)
      port.connect(chromecast)
      port.connect(chromecast)
      let heard = events.sessions
      let starts = sdk.started.count
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        "aLostSessionAskedTwiceStillRestartsItsReceiver",
        events.sessions == heard && sdk.started.count == starts + 1 && sdk.started.last?.id == chromecast.id
      )
    }

    // A Disconnect while the connection back waits: nothing starts, and the lost session is left to the SDK.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = suspendedAfterADisconnect(sdk, events)
      port.connect(chromecast)
      port.disconnect(stopPlayback: true)
      sdk.clock.advance(RemoteTargetConstants.suspendedOwnEndMs + RemoteTargetConstants.sessionEndWaitMs)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, "Network connection error", 1)
      sdk.clock.advance(RemoteTargetConstants.receiverBackWaitMs)
      check(
        "aDisconnectWhileTheConnectionBackWaitsDropsIt",
        sdk.ended.isEmpty && sdk.started.isEmpty && events.sessions == lostThenDisconnected + ["ended device-a nil"]
      )
    }

    // The SDK keeping that suspended session: the connection ends in startFailed rather than Connecting for good.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      sdk.endAccepted = false
      sdk.running = RunningTargetSession(device: chromecast, connected: false, suspended: true)
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.disconnect(stopPlayback: true)
      port.connect(chromecast)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
      check(
        "aSuspendedSessionTheSdkKeepsFailsTheConnectionBack",
        sdk.ended == [false] && sdk.started.isEmpty
          && events.sessions == [
            "resuming device-a nil", "ended device-a nil", "startFailed device-a " + GoogleCastTargetPort.endRefused,
            "resumed device-a nil",
          ]
      )
    }

    // A switch whose end never comes: the receiver asked fails instead of Connecting for good.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.connect(streamer)
      sdk.sessionWatches.last??("ending", chromecast, nil, nil)
      sdk.clock.advance(RemoteTargetConstants.sessionEndWaitMs)
      check(
        "aSwitchWhoseEndNeverComesFails",
        sdk.ended == [true] && sdk.started.isEmpty
          && events.sessions == [
            "resumed device-a nil", "ending device-a nil", "startFailed device-b " + GoogleCastTargetPort.endNeverCame,
          ]
      )
    }

    // Asked again while that session is being ended: it starts again once the end comes, as for a switch back, and the
    // end itself stays away from the hub.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = launching(sdk, events)
      port.disconnect(stopPlayback: true)
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      port.connect(chromecast)
      let whileEnding = sdk.started
      sdk.sessionWatches.last??("ending", chromecast, nil, nil)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        "aConnectionBackWhileTheCancelledSessionEndsWaitsForItsEnd",
        whileEnding == [chromecast] && sdk.started == [chromecast, chromecast]
          && events.sessions == ["starting device-a nil", "ended device-a nil"]
      )
    }

    // The same when that end never comes: the end the deferred Stop asked armed no wait, so the receiver stayed
    // Connecting with no way to a start or a failure.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = launching(sdk, events)
      port.disconnect(stopPlayback: true)
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      port.connect(chromecast)
      sdk.clock.advance(RemoteTargetConstants.sessionEndWaitMs)
      check(
        "aConnectionBackWhoseCancelledSessionNeverEndsFails",
        events.sessions.last == "startFailed device-a " + GoogleCastTargetPort.endNeverCame
      )
    }

    // Cancel, then another receiver at once: the SDK starts none while the first session is there, so the switch ends
    // it, and that end neither stops nor disturbs the new connection.
    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = launching(sdk, events)
      port.disconnect(stopPlayback: true)
      port.connect(streamer)
      let atTheSwitch = sdk.ended
      sdk.sessionWatches.last??("ending", chromecast, nil, nil)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      sdk.running = RunningTargetSession(device: streamer, connected: false)
      sdk.sessionWatches.last??("starting", streamer, nil, nil)
      sdk.running = RunningTargetSession(device: streamer, connected: true)
      sdk.sessionWatches.last??("started", streamer, nil, nil)
      check(
        "aConnectionAfterACancelIsNotStopped",
        atTheSwitch == [true] && sdk.ended == [true] && sdk.started == [chromecast, streamer]
          && events.sessions == [
            "starting device-a nil", "ended device-a nil", "starting device-b nil", "started device-b nil",
          ]
      )
    }

    // GCKSessionManager.startSession(with:) answers NO while a session is established: a switch ends it
    // first, and starts the other receiver once the SDK reports the end.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.connect(streamer)
      let endedFirst = sdk.ended == [true] && sdk.started.isEmpty
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        "aSwitchEndsTheRunningSessionThenStartsTheOther",
        endedFirst && sdk.started == [streamer]
          && events.sessions == ["resumed device-a nil", "ended device-a nil"]
      )
    }

    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.sessionStarts = false
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.connect(streamer)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check(
        "aSwitchTheSdkRefusesAfterTheEndFails",
        events.sessions.last == "startFailed device-b " + GoogleCastTargetPort.startRefused
      )
    }

    // A second request while a switch waits for the old end asks the SDK nothing more: it only changes the
    // receiver that starts once that end comes (the SDK may answer NO to an end already under way).
    do {
      let sdk = Sdk()
      let kitchen = TargetDevice(id: "device-c", name: "Kitchen", model: "Chromecast")
      sdk.receivers = [chromecast, streamer, kitchen]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.connect(streamer)
      sdk.endAccepted = false
      port.connect(kitchen)
      let endedOnce = sdk.ended == [true] && !events.sessions.contains { $0.hasPrefix("startFailed") }
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check("aSecondRequestDuringASwitchEndsTheOldSessionOnce", endedOnce && sdk.started == [kitchen])
    }

    // A disconnect the SDK refuses keeps the session, and says why instead of resolving in silence.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.endAccepted = false
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.disconnect(stopPlayback: true)
      check(
        "aDisconnectTheSdkRefusesSaysSo",
        events.sessions.last == "endRefused device-a " + GoogleCastTargetPort.disconnectRefused
      )
    }

    // endSessionAndStopCasting answering NO keeps the session: the switch cannot start, and says so,
    // and a later end of that session does not start it either.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.endAccepted = false
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.connect(streamer)
      let refused = events.sessions.last == "startFailed device-b " + GoogleCastTargetPort.endRefused
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check("aSwitchWhoseEndTheSdkRefusesFails", refused && sdk.started.isEmpty)
    }

    do {
      let sdk = Sdk()
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      sdk.volume = (0.3, false)
      let events = PortEventsRecording()
      sdk.port().start(events: events)
      check("theSessionVolumeIsReadAtStart", events.volumes == ["0.3 false"])
    }

    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      // Joining a receiver app, the SDK starts the session before the receiver's first status: its
      // volume reads 0 until then (bench, 04/11). The level comes with didReceiveDeviceVolume.
      sdk.volume = (0.0, false)
      sdk.sessionWatches.last??("started", chromecast, nil, nil)
      sdk.sessionWatches.last??("resumed", chromecast, nil, nil)
      let atTheEvents = events.volumes
      sdk.volumeWatches.last??(0.86, false)
      check("aStartedSessionWaitsForTheReceiverVolume", atTheEvents.isEmpty && events.volumes == ["0.86 false"])
    }

    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      sdk.volumeWatches.last??(0.7, true)
      check("aVolumeChangeFromTheSdkIsForwarded", events.volumes == ["0.7 true"])
    }

    do {
      let sdk = Sdk()
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let port = sdk.port()
      port.start(events: PortEventsRecording())
      port.setVolume(0.4)
      port.setMuted(true)
      check("aVolumeSetReachesTheSession", sdk.volumesSet == [0.4] && sdk.mutesSet == [true])
    }

    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      sdk.sessionWatches.last??("ended", chromecast, "Cast session status code 2155 (2155)", 2155)
      check("anEndCarriesTheSdkCode", events.codes == [2155])
    }

    // The sheet's icon: a TV for a receiver with a screen, a speaker for one without.
    do {
      let speaker = TargetDevice(id: "id-s", name: "", model: "Google Home", videoOut: false)
      check("aDeviceWithoutVideoOutSaysSo", !speaker.videoOut && value(speaker.toDictionary(), "videoOut") as? Bool == false)
    }

    // A Google TV whose sound the TV sets through HDMI-CEC is a fixed-volume session reporting 0: that is no level,
    // and nothing for the sheet's slider (bench, 04/11).
    do {
      let fixed = GoogleCastTargetPort.reportedLevel(0, muted: false, fixedVolume: true)
      let variable = GoogleCastTargetPort.reportedLevel(0.86, muted: true, fixedVolume: false)
      check("aFixedVolumeReceiverReportsNoLevel", fixed == nil && variable?.0 == 0.86 && variable?.1 == true)
    }

    // Asked again before its session ended for a switch: the receiver starts again once that end comes,
    // and the one the switch asked for never does.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let port = sdk.port()
      port.start(events: PortEventsRecording())
      port.connect(streamer)
      port.connect(chromecast)
      let endedOnce = sdk.ended == [true]
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check("aSwitchBackBeforeTheOldEndRestartsTheOldReceiver", endedOnce && sdk.started == [chromecast])
    }

    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      sdk.running = RunningTargetSession(device: chromecast, connected: false)
      let port = sdk.port()
      port.start(events: PortEventsRecording())
      port.connect(chromecast)
      check("theReceiverAlreadyInSessionAsksNothing", sdk.ended.isEmpty && sdk.started.isEmpty)
    }

    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast, streamer]
      sdk.running = RunningTargetSession(device: chromecast, connected: true)
      let port = sdk.port()
      port.start(events: PortEventsRecording())
      port.connect(streamer)
      port.disconnect(stopPlayback: true)
      sdk.running = nil
      sdk.sessionWatches.last??("ended", chromecast, nil, nil)
      check("aDisconnectDuringASwitchDropsTheSwitch", sdk.started.isEmpty)
    }

    do {
      let sdk = Sdk()
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.disconnect(stopPlayback: false)
      check("disconnectBeforeASessionStartedEndsTheRequest", sdk.ended.isEmpty && events.sessions == ["ended nil nil"])
    }

    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      let events = PortEventsRecording()
      let port = sdk.port()
      port.start(events: events)
      port.startDiscovery()
      port.startDiscovery()
      sdk.receivers = [chromecast, streamer]
      sdk.deviceWatches.last??()
      check(
        "discoveryListsTheRoutesAndFollowsThem",
        sdk.discovery == [true] && events.deviceLists == [[chromecast], [chromecast, streamer]]
          && port.devices() == [chromecast, streamer]
      )
    }

    // The module listed what the SDK had found as soon as it listened, before any discovery call.
    do {
      let sdk = Sdk()
      sdk.receivers = [chromecast]
      let events = PortEventsRecording()
      sdk.port().start(events: events)
      check("theDeviceListIsReportedAtStart", events.deviceLists == [[chromecast]] && sdk.deviceWatches.count == 1)
    }

    do {
      let sdk = Sdk()
      let port = sdk.port()
      port.start(events: PortEventsRecording())
      port.startDiscovery()
      port.stop()
      check(
        "stopLetsGoOfTheSdk",
        sdk.sessionWatches.last.map { $0 == nil } == true && sdk.deviceWatches.last.map { $0 == nil } == true
          && sdk.discovery == [true, false]
      )
    }
  }

  /// Timers that run only when the test moves time on.
  final class Clock {
    private var now = 0.0
    private var tasks: [(id: Int, at: Double, run: () -> Void)] = []
    private var lastId = 0

    // Held by what it schedules for, so a test may drop the clock and keep the probe.
    var schedule: (Double, @escaping () -> Void) -> (() -> Void) {
      { delay, run in
        self.lastId += 1
        let id = self.lastId
        self.tasks.append((id, self.now + delay, run))
        return { self.tasks.removeAll { $0.id == id } }
      }
    }

    // Earliest deadline first, insertion order at a tie, each run at its own time: what a timer schedules counts
    // from there, as when the test moves time on step by step.
    func advance(_ ms: Double) {
      let target = now + ms
      while let task = tasks.filter({ $0.at <= target }).min(by: { ($0.at, $0.id) < ($1.at, $1.id) }) {
        tasks.removeAll { $0.id == task.id }
        now = task.at
        task.run()
      }
      now = target
    }
  }

  // The debug probe on the real hub and a fake port: the same cases as CastTargetProbeTest.kt.
  static func probeCases() {
    let chromecast = TargetDevice(id: "device-a", name: "Living room", model: "Chromecast")
    let streamer = TargetDevice(id: "device-b", name: "Bedroom", model: "Google TV Streamer")
    let hold = CastTargetProbe.connectedHoldMs

    func run(
      _ name: String, keep: Bool = false, holdMs: Double = CastTargetProbe.connectedHoldMs, back: Bool = false,
      stop: Bool = true, volume: Double? = nil, mute: Bool? = nil, port: FakeTargetPort,
      presentSheet: (() -> Bool)? = nil, before: (RemoteTargetHub) -> Void = { _ in }
    ) -> (CastTargetProbe, Clock, () -> [String]) {
      let hub = RemoteTargetHub()
      hub.install(port)
      before(hub)
      let clock = Clock()
      var logs: [String] = []
      let probe = CastTargetProbe(
        hub: hub, deviceName: name, keep: keep, holdMs: holdMs, back: back, stop: stop, volume: volume, mute: mute,
        presentSheet: presentSheet, schedule: clock.schedule
      ) { logs.append($0) }
      probe.start()
      return (probe, clock, { logs })
    }

    do {
      let port = FakeTargetPort()
      let (probe, clock, logs) = run("bed", port: port)
      let discovering = port.discovering
      port.discover([chromecast, streamer])
      clock.advance(CastTargetProbe.partialMatchSettleMs)
      port.emit("starting", streamer)
      port.emit("started", streamer)
      clock.advance(hold)
      port.emit("ending", streamer)
      port.emit("ended", streamer)
      check(
        "connectsHoldsThenDisconnectsTheNamedDevice",
        discovering && port.connects == [streamer] && port.disconnects == [true] && !probe.isActive && !port.discovering
          && logs() == [
            "armed for \"bed\" state=none target=- reconnecting=false error=-",
            "found Bedroom",
            "state=connecting target=Bedroom reconnecting=false error=-",
            "state=connected target=Bedroom reconnecting=false error=-",
            "disconnecting",
            "state=ending target=Bedroom reconnecting=false error=-",
            "state=none target=- reconnecting=false error=-",
            "done",
          ]
      )
    }

    // The iOS chain (-CastTargetProbeThen) starts the next probe from the end of the first.
    do {
      let port = FakeTargetPort()
      let hub = RemoteTargetHub()
      hub.install(port)
      var results: [String] = []
      let probe = CastTargetProbe(hub: hub, deviceName: "Living room", keep: true, schedule: Clock().schedule) { _ in }
      probe.onFinish = { results.append($0) }
      probe.start()
      port.discover([chromecast])
      port.emit("started", chromecast)
      check("aFinishedProbeSaysHowItEnded", results == ["done, still connected"] && !probe.isActive)
    }

    // On iOS the SDK resumed the session after a relaunch while a probe watched for another name.
    do {
      let port = FakeTargetPort()
      let (probe, clock, logs) = run("kitchen", port: port)
      port.emit("started", chromecast)
      clock.advance(CastTargetProbe.discoveryTimeoutMs)
      check(
        "aConnectionToAnotherReceiverIsNotTheProbes",
        port.disconnects.isEmpty && logs().last == "failed: no device named \"kitchen\"" && !probe.isActive
      )
    }

    // The bench has "Salon" and "Salon - Chromecast": a name that is a whole device name means that device.
    do {
      let castDevice = TargetDevice(id: "device-c", name: "Salon - Chromecast")
      let streamerDevice = TargetDevice(id: "device-s", name: "Salon")
      let port = FakeTargetPort()
      // The hub holds the probe weakly: the test keeps it until the check.
      let (probe, _, _) = run("salon", port: port)
      port.discover([castDevice, streamerDevice])
      check("aWholeNameWinsOverAPartOfAnother", port.connects == [streamerDevice] && probe.isActive)
    }

    // iOS lists receivers one at a time: a part of a name waits for the whole name to show up.
    do {
      let castDevice = TargetDevice(id: "device-c", name: "Salon - Chromecast")
      let streamerDevice = TargetDevice(id: "device-s", name: "Salon")
      let port = FakeTargetPort()
      let (probe, _, _) = run("salon", port: port)
      port.discover([castDevice])
      let waited = port.connects.isEmpty
      port.discover([castDevice, streamerDevice])
      check("aPartOfANameWaitsForTheWholeName", waited && port.connects == [streamerDevice] && probe.isActive)
    }

    do {
      let port = FakeTargetPort()
      let (probe, clock, _) = run("living", port: port)
      port.discover([chromecast])
      let waited = port.connects.isEmpty
      clock.advance(CastTargetProbe.partialMatchSettleMs)
      check("aPartOfANameConnectsOnceDiscoverySettles", waited && port.connects == [chromecast] && probe.isActive)
    }

    // The header's Cast button starts discovery when it mounts and never stops it: a probe's end kept it off.
    do {
      let port = FakeTargetPort()
      let hub = RemoteTargetHub()
      hub.install(port)
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      let clock = Clock()
      let probe = CastTargetProbe(hub: hub, deviceName: "kitchen", keep: false, schedule: clock.schedule) { _ in }
      probe.start()
      clock.advance(CastTargetProbe.discoveryTimeoutMs)
      check("aProbeLeavesTheDiscoveryTheAppAsked", !probe.isActive && port.discovering)
    }

    // `then` asks the second receiver once the first is connected: the first session has to stay up for
    // that switch to run live, and `back` is for the probe that switches.
    do {
      let lone = CastTargetProbe.firstOfChain(keep: false, then: nil, back: true)
      let chained = CastTargetProbe.firstOfChain(keep: false, then: "Bedroom", back: true)
      let blank = CastTargetProbe.firstOfChain(keep: false, then: "", back: false)
      check("aNextReceiverKeepsTheFirstSessionUp", chained.keep && !lone.keep && !blank.keep)
      check("backBelongsToTheProbeThatSwitches", lone.back && !chained.back)
      // The probe that switches is the one the README's hold and lost receiver run on, as each Android
      // broadcast reads its own keep.
      let released = CastTargetProbe.secondOfChain(keep: false, back: true)
      let kept = CastTargetProbe.secondOfChain(keep: true, back: false)
      check("theProbeThatSwitchesTakesTheKeepAsked", !released.keep && kept.keep)
      check("theProbeThatSwitchesTakesBack", released.back && !kept.back)
    }

    // The bench proof of a switch asked back: the receiver held when the probe started is asked again
    // before the switch has ended its session, and the probe ends connected to it.
    do {
      let port = FakeTargetPort(known: [chromecast, streamer])
      let (probe, _, logs) = run("Bedroom", keep: true, back: true, port: port, before: { _ in port.emit("started", chromecast) })
      port.discover([chromecast, streamer])
      port.emit("ending", chromecast)
      port.emit("ended", chromecast, error: "Cast session status code 2155 (2155)")
      port.emit("starting", chromecast)
      port.emit("started", chromecast)
      check(
        "aProbeAskedToGoBackEndsOnTheReceiverItLeft",
        port.connects == [streamer, chromecast] && !probe.isActive
          && Array(logs().dropFirst()) == [
            "found Bedroom",
            "asking Living room again",
            "state=ending target=Living room reconnecting=false error=-",
            "state=connecting target=Living room reconnecting=false error=-",
            "state=connected target=Living room reconnecting=false error=-",
            "done, still connected",
          ]
      )
    }

    // A refused switch used to publish nothing: the probe waited 30 s and said "never connected".
    do {
      let port = FakeTargetPort(known: [chromecast, streamer], refuses: [streamer.id])
      let (probe, _, logs) = run("Bedroom", port: port, before: { _ in port.emit("started", chromecast) })
      port.discover([chromecast, streamer])
      check(
        "aRefusedSwitchFailsTheProbeWithItsCause",
        !probe.isActive && logs().last == "failed: connection failed error=refused"
      )
    }

    // Finished inside its first request, the probe must not go on to ask the receiver it was leaving.
    do {
      let port = FakeTargetPort(known: [chromecast, streamer], refuses: [streamer.id])
      let (probe, _, _) = run("Bedroom", back: true, port: port, before: { _ in port.emit("started", chromecast) })
      port.discover([chromecast, streamer])
      check("aProbeThatFinishedInsideTheRequestAsksNothingMore", port.connects == [streamer] && !probe.isActive)
    }

    do {
      let port = FakeTargetPort(known: [chromecast, streamer])
      let (probe, _, logs) = run("Bedroom", back: true, port: port, before: { _ in port.emit("started", chromecast) })
      port.discover([streamer])
      check(
        "aBackWithTheHeldReceiverUnlistedAsksNothing",
        port.connects.isEmpty && !probe.isActive
          && logs().last == "failed: Living room is not listed, nothing to go back to"
      )
    }

    // The app switched receivers during the hold: the session is no longer the probe's to end.
    do {
      let port = FakeTargetPort(known: [chromecast, streamer])
      var hub: RemoteTargetHub?
      let (probe, clock, logs) = run("Living room", port: port, before: { hub = $0 })
      port.discover([chromecast, streamer])
      port.emit("started", chromecast)
      _ = hub?.connect(deviceId: streamer.id)
      port.emit("ending", chromecast)
      port.emit("ended", chromecast, error: "Cast session status code 2155 (2155)")
      port.emit("started", streamer)
      clock.advance(CastTargetProbe.connectedHoldMs)
      check(
        "theHoldLeavesASessionTheProbeDidNotOpen",
        port.disconnects.isEmpty && !probe.isActive && logs().last == "failed: the session went to Bedroom"
      )
    }

    // Armed on the receiver already connected, the probe holds that session and ends it: the hold's check
    // took it for another receiver's session, since that path never named the probe's device (bench, 04/11).
    do {
      let port = FakeTargetPort(known: [chromecast])
      let (probe, clock, logs) = run("Living room", port: port, before: { _ in port.emit("started", chromecast) })
      clock.advance(CastTargetProbe.connectedHoldMs)
      check(
        "aProbeArmedOnItsConnectedReceiverHoldsThenEndsIt",
        port.disconnects == [true] && logs().last == "disconnecting" && probe.isActive
      )
    }

    // The output sheet's "Disconnect" leaves the TV playing: the probe ends a session the same way.
    do {
      let port = FakeTargetPort(known: [chromecast])
      let (probe, clock, logs) = run("Living room", stop: false, port: port, before: { _ in port.emit("started", chromecast) })
      clock.advance(CastTargetProbe.connectedHoldMs)
      check(
        "aProbeAskedNotToStopLeavesTheReceiver",
        port.disconnects == [false] && logs().last == "disconnecting without stopping the receiver" && probe.isActive
      )
    }

    do {
      let port = FakeTargetPort(known: [chromecast])
      var presented = 0
      let (_, _, logs) = run("Living room", port: port, presentSheet: { presented += 1; return true })
      check("aProbeAskedForTheSheetPresentsIt", presented == 1 && logs().dropFirst().first == "presenting the output sheet")
    }

    // The sheet's discovery can list the receiver inside its presentation: the connection it starts keeps its own wait.
    do {
      let port = FakeTargetPort(known: [chromecast], listsOnDiscovery: true)
      var hub: RemoteTargetHub?
      let (probe, clock, _) = run(
        "Living room", port: port, presentSheet: { hub?.startDiscovery(owner: RemoteTargetHub.sheetDiscovery); return true },
        before: { hub = $0 }
      )
      clock.advance(CastTargetProbe.discoveryTimeoutMs)
      check("aReceiverTheSheetListsKeepsItsConnectionWait", port.connects == [chromecast] && probe.isActive)
    }

    // A namesake of the connected receiver can come first in the sheet's discovery: the probe holds its own session.
    do {
      let namesake = TargetDevice(id: "device-c", name: "Living room", model: "Chromecast")
      let port = FakeTargetPort(known: [namesake, chromecast], listsOnDiscovery: true)
      var hub: RemoteTargetHub?
      _ = run(
        "Living room", port: port, presentSheet: { hub?.startDiscovery(owner: RemoteTargetHub.sheetDiscovery); return true },
        before: {
          hub = $0
          port.emit("started", chromecast)
        }
      )
      check("aConnectedProbeKeepsItsSessionWhenTheSheetListsANamesake", port.connects.isEmpty)
    }

    // A refusal inside the sheet's presentation ends the probe: it then starts no discovery of its own.
    do {
      let port = FakeTargetPort(known: [chromecast], listsOnDiscovery: true, refuses: [chromecast.id])
      var hub: RemoteTargetHub?
      let (probe, _, _) = run(
        "Living room", port: port, presentSheet: { hub?.startDiscovery(owner: RemoteTargetHub.sheetDiscovery); return true },
        before: { hub = $0 }
      )
      hub?.stopDiscovery(owner: RemoteTargetHub.sheetDiscovery)
      check("aProbeEndedInsideTheSheetStartsNoDiscovery", !probe.isActive && !port.discovering)
    }

    do {
      let port = FakeTargetPort(known: [chromecast])
      let (probe, _, logs) = run("Living room", mute: true, port: port, before: { _ in port.emit("started", chromecast) })
      check(
        "aProbeAskedToMuteMutes",
        port.mutes == [true] && logs().last == "setting the mute to true" && probe.isActive
      )
    }

    // The volume proof reads the level the receiver reports back, not the one asked.
    do {
      let port = FakeTargetPort(known: [chromecast])
      let (probe, _, logs) = run("Living room", volume: 0.4, port: port, before: { _ in port.emit("started", chromecast) })
      let asked = port.volumes == [0.4] && logs().last == "setting the volume to 0.40"
      // The receiver's own report, not the level asked.
      port.events?.volumeChanged(level: 0.35, muted: false)
      check("aProbeAskedForAVolumeSetsIt", asked && logs().last == "volume=0.35 muted=false" && probe.isActive)
    }

    // A part of a name whose receiver left before the settle ended must not keep a later one waiting.
    do {
      let port = FakeTargetPort()
      // The hub holds its listeners weakly: the probe has to outlive the case.
      let (probe, clock, _) = run("living", port: port)
      port.discover([chromecast])
      port.discover([])
      clock.advance(CastTargetProbe.partialMatchSettleMs)
      port.discover([chromecast])
      clock.advance(CastTargetProbe.partialMatchSettleMs)
      check("aPartialMatchThatLeftCanSettleAgain", port.connects == [chromecast] && probe.isActive)
    }

    // A port that lists its receivers inside startDiscovery: the probe connects there, and the discovery
    // timeout set after it replaced the connection's, so a slow connection failed as an unknown name.
    do {
      let port = FakeTargetPort(known: [streamer], listsOnDiscovery: true)
      let (probe, clock, logs) = run("Bedroom", port: port)
      port.emit("starting", streamer)
      clock.advance(CastTargetProbe.discoveryTimeoutMs + 1_000)
      port.emit("started", streamer)
      check(
        "aReceiverListedWhileDiscoveryStartsKeepsTheConnectionWait",
        port.connects == [streamer] && probe.isActive && !logs().contains { $0.hasPrefix("failed") }
          && logs().contains("state=connected target=Bedroom reconnecting=false error=-")
      )
    }

    do {
      let port = FakeTargetPort()
      let (probe, clock, logs) = run("kitchen", port: port)
      port.discover([chromecast])
      clock.advance(CastTargetProbe.discoveryTimeoutMs)
      check(
        "aDeviceDiscoveryNeverListsFails",
        logs().last == "failed: no device named \"kitchen\"" && port.connects.isEmpty && !probe.isActive
          && !port.discovering
      )
    }

    do {
      let port = FakeTargetPort()
      let (probe, _, logs) = run("Living room", port: port)
      port.discover([chromecast])
      port.emit("startFailed", chromecast, error: "timeout")
      check(
        "aConnectionTheSdkRefusesFailsWithItsError",
        logs().last == "failed: connection failed error=timeout" && !probe.isActive
      )
    }

    do {
      let port = FakeTargetPort()
      let (probe, clock, logs) = run("Living room", port: port)
      port.discover([chromecast])
      clock.advance(CastTargetProbe.connectTimeoutMs)
      check("aConnectionThatNeverLandsFails", logs().last == "failed: never connected" && !probe.isActive)
    }

    do {
      let port = FakeTargetPort()
      let (probe, clock, logs) = run("Living room", port: port)
      port.discover([chromecast])
      port.emit("started", chromecast)
      clock.advance(hold)
      clock.advance(CastTargetProbe.endTimeoutMs)
      check("aSessionThatNeverEndsFails", logs().last == "failed: never ended" && !probe.isActive)
    }

    do {
      let port = FakeTargetPort()
      let (probe, clock, logs) = run("Living room", keep: true, port: port)
      port.discover([chromecast])
      port.emit("started", chromecast)
      clock.advance(hold + CastTargetProbe.endTimeoutMs)
      check(
        "keepLeavesTheSessionUp",
        port.disconnects.isEmpty && logs().last == "done, still connected" && !probe.isActive
      )
    }

    // A switch: the old session ends, with no error, before the asked receiver starts.
    do {
      let port = FakeTargetPort(atStart: [("resumed", chromecast, nil)])
      let (probe, _, logs) = run("Bedroom", keep: true, port: port)
      port.discover([chromecast, streamer])
      port.emit("ending", chromecast)
      port.emit("ended", chromecast)
      port.emit("starting", streamer)
      port.emit("started", streamer)
      check(
        "aSwitchFromAnotherReceiverWaitsThroughItsEnd",
        port.connects == [streamer] && logs().last == "done, still connected"
          && !logs().contains { $0.hasPrefix("failed") } && !probe.isActive
      )
    }

    // The receiver-loss proof: the hold leaves time to cut the network, and the run logs how it ends.
    do {
      let port = FakeTargetPort()
      let (probe, clock, logs) = run("Living room", holdMs: 60_000, port: port)
      port.discover([chromecast])
      port.emit("started", chromecast)
      clock.advance(59_999)
      let held = port.disconnects.isEmpty
      port.emit("suspended", nil)
      port.emit("ended", nil, error: "network")
      check(
        "aSessionLostDuringALongHoldLogsItsEnd",
        held && !probe.isActive
          && Array(logs().suffix(3)) == [
            "state=connecting target=Living room reconnecting=true error=-",
            "state=none target=- reconnecting=false error=network",
            "done",
          ]
      )
    }

    do {
      let port = FakeTargetPort(atStart: [("resumed", chromecast, nil)])
      let (_, _, logs) = run("Living room", keep: true, port: port)
      check(
        "aSessionRunningAtArmingIsReadAsConnected",
        port.connects.isEmpty
          && logs() == [
            "armed for \"Living room\" state=connected target=Living room reconnecting=false error=-",
            "already connected to Living room",
            "done, still connected",
          ]
      )
    }

    // On the bench: connected to "Salon - Chromecast", the probe asked for "Salon" switches to the Streamer.
    do {
      let castDevice = TargetDevice(id: "device-c", name: "Salon - Chromecast")
      let streamerDevice = TargetDevice(id: "device-s", name: "Salon")
      let port = FakeTargetPort(atStart: [("resumed", castDevice, nil)])
      let (probe, _, logs) = run("Salon", keep: true, port: port)
      port.discover([castDevice, streamerDevice])
      check(
        "aPartOfTheConnectedNameStillLooksForAWholeOne",
        port.connects == [streamerDevice] && !logs().contains { $0.hasPrefix("already connected") } && probe.isActive
      )
    }

    do {
      let port = FakeTargetPort(atStart: [("resumed", chromecast, nil)])
      // The hub holds the probe weakly: the test keeps it until the check.
      let (probe, clock, logs) = run("living", keep: true, port: port)
      port.discover([chromecast])
      clock.advance(CastTargetProbe.partialMatchSettleMs)
      check(
        "aPartOfANameThatIsTheConnectedReceiverEndsAtOnce",
        port.connects.isEmpty && !probe.isActive
          && Array(logs().suffix(3)) == ["found Living room", "already connected to Living room", "done, still connected"]
      )
    }
  }

  // The fake receivers of a tier 1 build, and the choice between them and the SDK's port: the same
  // cases as FakeCastDevicesTest.kt and FakeCastDevicesWiringTest.kt. The script compiles this file
  // twice, the second time as a tier 1 build (-D FAKE_CAST_DEVICES, with --expect-fake).
  static func fakeDeviceCases() {
    let tv = FakeCastDevices.devices[0]
    let speaker = FakeCastDevices.devices[1]
    let connectDelay = RemoteTargetConstants.fakeConnectDelayMs
    let endDelay = RemoteTargetConstants.fakeEndDelayMs

    func started() -> (FakeCastDevices, Clock, PortEventsRecording) {
      let clock = Clock()
      let events = PortEventsRecording()
      let port = FakeCastDevices(schedule: clock.schedule)
      port.start(events: events)
      return (port, clock, events)
    }

    // A real receiver reports its level when the session opens: the fake ones do too, so tier 1 sees the slider.
    do {
      let clock = Clock()
      let hub = RemoteTargetHub()
      hub.install(FakeCastDevices(schedule: clock.schedule))
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      _ = hub.connect(deviceId: tv.id)
      clock.advance(RemoteTargetConstants.fakeConnectDelayMs)
      check("aStartedFakeSessionReportsItsLevel", hub.snapshot.volume == 1.0 && hub.snapshot.muted == false)
    }

    do {
      let clock = Clock()
      let hub = RemoteTargetHub()
      hub.install(FakeCastDevices(schedule: clock.schedule))
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      _ = hub.connect(deviceId: tv.id)
      clock.advance(connectDelay)
      hub.setVolume(0.4)
      let before = hub.snapshot.volume
      clock.advance(RemoteTargetConstants.fakeVolumeEchoMs)
      // The level the session started at, until the receiver echoes the new one.
      check("theFakeReceiverEchoesTheVolume", before == 1.0 && hub.snapshot.volume == 0.4)
    }

    // A switch inside the echo's delay must not report the TV's level on the speaker's session.
    do {
      let clock = Clock()
      let hub = RemoteTargetHub()
      hub.install(FakeCastDevices(schedule: clock.schedule))
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      _ = hub.connect(deviceId: tv.id)
      clock.advance(RemoteTargetConstants.fakeConnectDelayMs)
      hub.setVolume(0.3)
      _ = hub.connect(deviceId: speaker.id)
      clock.advance(RemoteTargetConstants.fakeConnectDelayMs)
      // The speaker's own level, never the TV's 0.3.
      check("aSwitchDropsThePendingVolumeEcho", hub.snapshot.target?.id == speaker.id && hub.snapshot.volume == 1.0)
    }

    check("theBenchSpeakerHasNoScreen", tv.videoOut && !speaker.videoOut)

    do {
      let (port, _, events) = started()
      port.startDiscovery()
      check(
        "discoveryListsTheTwoBenchDevices",
        port.devices().map(\.name) == ["Bench TV", "Bench Speaker"] && events.deviceLists == [FakeCastDevices.devices]
      )
    }

    do {
      let (port, clock, events) = started()
      port.connect(tv)
      let first = events.sessions
      clock.advance(connectDelay - 1)
      let early = events.sessions.count
      clock.advance(1)
      check(
        "aConnectionStartsThenStartedAfterItsDelay",
        first == ["starting fake-cast-living-room nil"] && early == 1
          && events.sessions == ["starting fake-cast-living-room nil", "started fake-cast-living-room nil"]
      )
    }

    do {
      let (port, clock, events) = started()
      port.connect(tv)
      clock.advance(connectDelay)
      port.disconnect(stopPlayback: true)
      clock.advance(endDelay)
      check(
        "aDisconnectEndsWithoutError",
        Array(events.sessions.dropFirst(2)) == ["ending fake-cast-living-room nil", "ended fake-cast-living-room nil"]
      )
    }

    do {
      let (port, clock, events) = started()
      port.connect(tv)
      clock.advance(connectDelay)
      port.connect(speaker)
      clock.advance(connectDelay)
      check(
        "anotherDeviceEndsTheFirstBeforeItStarts",
        Array(events.sessions.dropFirst(2)) == [
          "ending fake-cast-living-room nil", "ended fake-cast-living-room nil",
          "starting fake-cast-bedroom nil", "started fake-cast-bedroom nil",
        ]
      )
    }

    do {
      let (port, clock, events) = started()
      port.connect(tv)
      port.disconnect(stopPlayback: true)
      clock.advance(connectDelay + endDelay)
      check(
        "aDisconnectWhileConnectingNeverStarts",
        events.sessions == [
          "starting fake-cast-living-room nil", "ending fake-cast-living-room nil", "ended fake-cast-living-room nil",
        ]
      )
    }

    do {
      let (port, _, events) = started()
      port.disconnect(stopPlayback: false)
      check("aDisconnectWithNothingConnectedEnds", events.sessions == ["ended nil nil"])
    }

    do {
      let (port, _, events) = started()
      port.connect(livingRoom)
      check(
        "aDeviceOffTheBenchFailsToStart",
        events.sessions == ["startFailed device-a " + FakeCastDevices.notOnTheBench]
      )
    }

    do {
      let (port, clock, events) = started()
      port.connect(tv)
      port.stop()
      clock.advance(connectDelay)
      check("aStoppedPortSendsNothingMore", events.sessions == ["starting fake-cast-living-room nil"])
    }

    do {
      let clock = Clock()
      let hub = RemoteTargetHub()
      hub.install(FakeCastDevices(schedule: clock.schedule))
      hub.startDiscovery(owner: RemoteTargetHub.appDiscovery)
      let accepted = hub.connect(deviceId: "fake-cast-living-room")
      let connecting = hub.snapshot.phase
      clock.advance(connectDelay)
      var connected = state(.connected, .cast(tv))
      connected.volume = 1.0
      check(
        "theHubConnectsToAFakeReceiverById",
        accepted && connecting == .connecting && hub.snapshot == connected && hub.devices == FakeCastDevices.devices
      )
    }

    do {
      let expectFake = CommandLine.arguments.contains("--expect-fake")
      let real = FakeTargetPort()
      let schedule = Clock().schedule
      check("theBuildHasFakeDevicesOnlyWhenItAskedForThem", RemoteTargets.fakeDevices == expectFake)
      var warnings: [String] = []
      let realPort = RemoteTargets.portFor(fake: false, real: { real }, schedule: schedule) { warnings.append($0) }
      let quiet = warnings.isEmpty
      let fakePort = RemoteTargets.portFor(fake: true, real: { real }, schedule: schedule) { warnings.append($0) }
      // A build that should not have them shows it in the device log.
      check(
        "theRealPortUnlessTheBuildAskedForFakes",
        realPort === real && quiet && fakePort is FakeCastDevices && warnings == [RemoteTargets.fakeReceiversWarning]
      )
    }
  }

  static func main() {
    do {
      let machine = RemoteTargetMachine()
      let requested = machine.connectRequested(livingRoom)
      let connecting = machine.snapshot == state(.connecting, cast(livingRoom))
      let startingChanged = machine.sessionEvent("starting", device: livingRoom, error: nil)
      let startedChanged = machine.sessionEvent("started", device: livingRoom, error: nil)
      check(
        "aConnectionStartsThenConnects",
        requested && connecting && !startingChanged && startedChanged
          && machine.snapshot == state(.connected, cast(livingRoom))
      )
    }

    do {
      let machine = connected(to: livingRoom)
      let suspended = machine.sessionEvent("suspended", device: nil, error: nil)
      let reconnecting = machine.snapshot == state(.connecting, cast(livingRoom), reconnecting: true)
      let ended = machine.sessionEvent("ended", device: nil, error: "network")
      check(
        "aSuspendedSessionReconnectsThenEndsWithItsError",
        suspended && reconnecting && ended
          && machine.snapshot == state(.none, nil, error: "network", failedTarget: cast(livingRoom), lost: true)
      )
    }

    do {
      let machine = connected(to: livingRoom)
      var seen: [RemoteTargetSnapshot] = []
      for (event, device) in [("ending", livingRoom), ("ended", livingRoom), ("starting", bedroom), ("started", bedroom)] {
        if machine.sessionEvent(event, device: device, error: nil) { seen.append(machine.snapshot) }
      }
      check(
        "switchingDevicesEndsTheFirstBeforeTheSecond",
        seen.map(\.phase) == [.ending, .none, .connecting, .connected]
          && seen.map(\.target) == [cast(livingRoom), nil, cast(bedroom), cast(bedroom)]
      )
    }

    // Nothing promises the old session's end comes before the new one starts: a late end is the old session's.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.sessionEvent("ending", device: livingRoom, error: nil)
      _ = machine.sessionEvent("starting", device: bedroom, error: nil)
      let lateEnd = machine.sessionEvent("ended", device: livingRoom, error: nil)
      let stillConnecting = machine.snapshot == state(.connecting, cast(bedroom))
      let started = machine.sessionEvent("started", device: bedroom, error: nil)
      check(
        "anEndNamingAnotherDeviceLeavesTheNewOneAlone",
        !lateEnd && stillConnecting && started && machine.snapshot == state(.connected, cast(bedroom))
      )
    }

    do {
      let machine = connected(to: livingRoom)
      let refused = machine.sessionEvent("startFailed", device: bedroom, error: "refused")
      let ending = machine.sessionEvent("ending", device: bedroom, error: nil)
      check(
        "aRefusedStartOfAnotherDeviceLeavesTheConnectedOne",
        !refused && !ending && machine.snapshot == state(.connected, cast(livingRoom))
      )
    }

    do {
      let machine = connected(to: livingRoom)
      let ended = machine.sessionEvent("ended", device: nil, error: "network")
      check(
        "anEndWithoutADeviceStillEnds",
        ended && machine.snapshot == state(.none, nil, error: "network", failedTarget: cast(livingRoom), lost: true)
      )
    }

    // A receiver that plays nothing any more closes its app on its own after a while (Google's idle timeout), at the
    // end of a queue say, and the row under the TV read that end as a failure (iPhone bench, 03/12).
    do {
      let machine = connected(to: livingRoom)
      machine.mediaChanged(playing: true)
      machine.mediaChanged(playing: false)
      let ended = machine.sessionEvent("ended", device: livingRoom, error: "lost", code: 21)
      check("aReceiverThatPlayedNothingEndsWithoutAnError", ended && machine.snapshot == .none)
    }

    do {
      let playing = connected(to: livingRoom)
      playing.mediaChanged(playing: true)
      _ = playing.sessionEvent("ended", device: livingRoom, error: "lost", code: 21)
      // What the last session's receiver played is not the next one's.
      let next = connected(to: livingRoom)
      next.mediaChanged(playing: false)
      _ = next.sessionEvent("ended", device: livingRoom, error: nil)
      _ = next.sessionEvent("starting", device: livingRoom, error: nil)
      _ = next.sessionEvent("started", device: livingRoom, error: nil)
      _ = next.sessionEvent("ended", device: livingRoom, error: "lost", code: 21)
      var lost = state(.none, nil, error: "lost", failedTarget: cast(livingRoom), lost: true)
      lost.errorCode = 21
      check("aReceiverLostWhilePlayingStillEndsWithItsError", playing.snapshot == lost && next.snapshot == lost)
    }

    // On a device the Android SDK ends the old session with status 2155 when a switch selects another route.
    do {
      let machine = connected(to: livingRoom)
      let requested = machine.connectRequested(bedroom)
      var seen: [RemoteTargetSnapshot] = []
      let events: [(String, TargetDevice, String?)] = [
        ("ending", livingRoom, nil), ("ended", livingRoom, "Cast session status code 2155 (2155)"),
        ("starting", bedroom, nil), ("started", bedroom, nil),
      ]
      for (event, device, error) in events where machine.sessionEvent(event, device: device, error: error) {
        seen.append(machine.snapshot)
      }
      check(
        "aSwitchGoesFromTheOldReceiverToTheNewOneWithoutAnError",
        !requested
          && seen == [state(.ending, cast(livingRoom)), state(.connecting, cast(bedroom)), state(.connected, cast(bedroom))]
      )
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      // A switch the port refuses at once (a disabled route, an end the SDK keeps) leaves the receiver
      // that holds the session, with the cause: silence there left the sheet, and the probe, waiting.
      let refused = machine.sessionEvent("startFailed", device: bedroom, error: "busy")
      let kept = machine.snapshot == state(.connected, cast(livingRoom), error: "busy", failedTarget: cast(bedroom))
      let ended = machine.sessionEvent("ended", device: livingRoom, error: nil)
      check(
        "aSwitchRefusedBeforeTheOldEndKeepsTheOldReceiverAndSaysWhy",
        refused && kept && ended && machine.snapshot == .none
      )
    }

    // The only start in flight during a switch is the asked receiver's: a start failure without its device
    // is that one's, and ends the switch instead of leaving it connecting.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      _ = machine.sessionEvent("ended", device: livingRoom, error: "Cast session status code 2155 (2155)")
      let changed = machine.sessionEvent("startFailed", device: nil, error: "gone")
      check("aDeviceLessStartFailureDuringASwitchEndsWithItsError", changed && machine.snapshot == state(.none, nil, error: "gone", failedTarget: cast(bedroom)))
    }

    do {
      let machine = connected(to: livingRoom)
      machine.disconnectRequested()
      let changed = machine.sessionEvent("endRefused", device: livingRoom, error: "kept")
      check(
        "aRefusedEndKeepsTheReceiverAndSaysWhy",
        changed && machine.snapshot == state(.connected, cast(livingRoom), error: "kept", failedTarget: cast(livingRoom))
      )
    }

    // A Stop says the session is ending while it waits for the receiver's own stop: refused after that, the session is
    // still there, and a state left Ending would take no play and no other Stop.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.volumeChanged(level: 0.62, muted: false)
      machine.disconnectRequested()
      _ = machine.sessionEvent("ending", device: livingRoom, error: nil)
      let changed = machine.sessionEvent("endRefused", device: livingRoom, error: "kept")
      var kept = state(.connected, cast(livingRoom), error: "kept", failedTarget: cast(livingRoom))
      kept.volume = 0.62
      check("aRefusedEndAfterTheStopsWaitGivesTheReceiverBack", changed && machine.snapshot == kept)
    }

    // A launch the SDK gives up announces its end, then its failure: no session was up, so none is kept.
    do {
      let machine = RemoteTargetMachine()
      _ = machine.connectRequested(livingRoom)
      _ = machine.sessionEvent("starting", device: livingRoom, error: nil)
      _ = machine.sessionEvent("ending", device: livingRoom, error: nil)
      let changed = machine.sessionEvent("startFailed", device: livingRoom, error: "gone")
      check(
        "aLaunchThatFailsWhileItEndsKeepsNoReceiver",
        changed && machine.snapshot == state(.none, nil, error: "gone", failedTarget: cast(livingRoom))
      )
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      _ = machine.sessionEvent("ended", device: livingRoom, error: nil)
      let failed = machine.sessionEvent("startFailed", device: bedroom, error: "timeout")
      check(
        "aNewReceiverFailingAfterTheSwitchEndsWithItsError",
        failed && machine.snapshot == state(.none, nil, error: "timeout", failedTarget: cast(bedroom))
      )
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      machine.disconnectRequested()
      _ = machine.sessionEvent("ended", device: livingRoom, error: nil)
      check("aDisconnectDuringASwitchEndsForGood", machine.snapshot == .none)
    }

    do {
      let machine = RemoteTargetMachine()
      let changed = machine.sessionEvent("resumed", device: livingRoom, error: nil)
      check("aSessionResumedWithoutStartingIsConnected", changed && machine.snapshot == state(.connected, cast(livingRoom)))
    }

    do {
      let machine = RemoteTargetMachine()
      let resuming = machine.sessionEvent("resuming", device: livingRoom, error: nil)
      let reconnecting = machine.snapshot == state(.connecting, cast(livingRoom), reconnecting: true)
      let resumed = machine.sessionEvent("resumed", device: livingRoom, error: nil)
      check(
        "aResumeAtLaunchReconnectsBeforeItConnects",
        resuming && reconnecting && resumed && machine.snapshot == state(.connected, cast(livingRoom))
      )
    }

    // The output sheet's slider and mute follow the receiver's own volume, as the SDK reports it.
    do {
      let machine = connected(to: livingRoom)
      let changed = machine.volumeChanged(level: 0.62, muted: false)
      check("aVolumeChangeWhileConnectedIsPublished", changed && machine.snapshot.volume == 0.62 && !machine.snapshot.muted)
    }

    do {
      let machine = RemoteTargetMachine()
      let changed = machine.volumeChanged(level: 0.62, muted: false)
      check("aVolumeChangeWithNoTargetIsIgnored", !changed && machine.snapshot.volume == nil)
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.volumeChanged(level: 0.62, muted: true)
      _ = machine.sessionEvent("ended", device: livingRoom, error: nil)
      check("anEndForgetsTheVolume", machine.snapshot.volume == nil && !machine.snapshot.muted)
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.volumeChanged(level: 0.5, muted: false)
      _ = machine.sessionEvent("suspended", device: nil, error: nil)
      _ = machine.sessionEvent("resumed", device: livingRoom, error: nil)
      check("theSameSessionKeepsItsVolume", machine.snapshot.volume == 0.5)
    }

    // The sheet writes the cause on the row of the receiver it belongs to, with the SDK's code for it.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.sessionEvent("ended", device: livingRoom, error: "Cast session status code 2155 (2155)", code: 2155)
      let named = machine.snapshot.errorCode == 2155 && machine.snapshot.failedTarget?.id == livingRoom.id
      _ = machine.connectRequested(livingRoom)
      check(
        "aFailedEndNamesItsTargetAndCode",
        named && machine.snapshot.errorCode == nil && machine.snapshot.failedTarget == nil
      )
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      _ = machine.sessionEvent("startFailed", device: bedroom, error: "busy", code: 2004)
      check(
        "aRefusedSwitchNamesTheReceiverThatFailed",
        machine.snapshot.target == cast(livingRoom) && machine.snapshot.failedTarget == cast(bedroom)
          && machine.snapshot.errorCode == 2004
      )
    }

    // A new request replaces the failure the last one left, so the same refusal again is news: the sheet's row that
    // waits for it reads it, instead of connecting for good.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      _ = machine.sessionEvent("startFailed", device: bedroom, error: "busy", code: 2004)
      let cleared = machine.connectRequested(bedroom)
        && machine.snapshot.failedTarget == nil && machine.snapshot.error == nil
      let published = machine.sessionEvent("startFailed", device: bedroom, error: "busy", code: 2004)
      check(
        "aRequestAgainAfterARefusalPublishesTheNextRefusal",
        cleared && published && machine.snapshot.target == cast(livingRoom)
          && machine.snapshot.failedTarget == cast(bedroom)
      )
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.sessionEvent("ended", device: livingRoom, error: nil)
      check("anEndTheUserAskedForNamesNoFailure", machine.snapshot.failedTarget == nil && machine.snapshot.errorCode == nil)
    }

    // A failure is read once: a sheet that showed it clears it on closing, so it is not drawn again later.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.sessionEvent("ended", device: livingRoom, error: "lost", code: 2155)
      let cleared = machine.clearFailure()
      check("aClearedFailureLeavesNoCause", cleared && machine.snapshot == .none && !machine.clearFailure())
    }

    // A session the SDK kept keeps its cause until it ends: only a failure with nothing held is cleared.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.sessionEvent("endRefused", device: livingRoom, error: "kept")
      check("aHeldSessionKeepsItsCause", !machine.clearFailure() && machine.snapshot.error == "kept")
    }

    do {
      let connectedMachine = connected(to: livingRoom)
      _ = connectedMachine.volumeChanged(level: 0.62, muted: true)
      let shape = connectedMachine.snapshot.toDictionary()
      let failedMachine = connected(to: livingRoom)
      _ = failedMachine.sessionEvent("ended", device: livingRoom, error: "lost", code: 2155)
      let failed = failedMachine.snapshot.toDictionary()
      let failedTarget = value(failed, "failedTarget") as? [String: Any?]
      check(
        "theJsShapeCarriesTheNewFields",
        value(shape, "volume") as? Double == 0.62 && value(shape, "muted") as? Bool == true
          && value(shape, "errorCode") == nil && value(shape, "failedTarget") == nil
          && value(failed, "errorCode") as? Int == 2155 && value(failedTarget, "id") as? String == "device-a"
      )
    }

    // A late end of the receiver a switch left must not end the one that took over and is ending now.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      _ = machine.sessionEvent("ending", device: livingRoom, error: nil)
      _ = machine.sessionEvent("starting", device: bedroom, error: nil)
      _ = machine.sessionEvent("started", device: bedroom, error: nil)
      _ = machine.sessionEvent("ending", device: bedroom, error: nil)
      let changed = machine.sessionEvent("ended", device: livingRoom, error: "Cast session status code 2155 (2155)")
      check("aLateEndOfTheOldReceiverLeavesTheNewOneEnding", !changed && machine.snapshot == state(.ending, cast(bedroom)))
    }

    // Asked again while a switch takes its session away: the end of that session leads back to it.
    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      let requested = machine.connectRequested(livingRoom)
      _ = machine.sessionEvent("ending", device: livingRoom, error: nil)
      _ = machine.sessionEvent("ended", device: livingRoom, error: "Cast session status code 2155 (2155)")
      let back = machine.snapshot == state(.connecting, cast(livingRoom))
      _ = machine.sessionEvent("starting", device: livingRoom, error: nil)
      _ = machine.sessionEvent("started", device: livingRoom, error: nil)
      check(
        "askingTheHeldReceiverAgainDuringASwitchLeadsBackToIt",
        !requested && back && machine.snapshot == state(.connected, cast(livingRoom))
      )
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.connectRequested(bedroom)
      _ = machine.connectRequested(livingRoom)
      _ = machine.sessionEvent("ended", device: livingRoom, error: "Cast session status code 2155 (2155)")
      let changed = machine.sessionEvent("startFailed", device: livingRoom, error: "busy")
      check(
        "theHeldReceiverAskedBackThenFailingEndsWithItsError",
        changed && machine.snapshot == state(.none, nil, error: "busy", failedTarget: cast(livingRoom))
      )
    }

    do {
      let machine = connected(to: livingRoom)
      let requested = machine.connectRequested(bedroom)
      check("aRequestWhileConnectedChangesNothing", !requested && machine.snapshot == state(.connected, cast(livingRoom)))
    }

    do {
      let machine = RemoteTargetMachine()
      _ = machine.connectRequested(livingRoom)
      let failed = machine.sessionEvent("startFailed", device: livingRoom, error: "timeout")
      check("aFailedStartEndsWithItsError", failed && machine.snapshot == state(.none, nil, error: "timeout", failedTarget: cast(livingRoom)))
    }

    do {
      let machine = connected(to: livingRoom)
      _ = machine.sessionEvent("ended", device: livingRoom, error: "network")
      let requested = machine.connectRequested(bedroom)
      check("aNewConnectionClearsThePreviousError", requested && machine.snapshot.error == nil)
    }

    do {
      let machine = connected(to: livingRoom)
      let changed = machine.sessionEvent("rebooted", device: bedroom, error: "odd")
      check("anUnknownEventChangesNothing", !changed && machine.snapshot == state(.connected, cast(livingRoom)))
    }

    do {
      let shape = connected(to: livingRoom).snapshot.toDictionary()
      let target = value(shape, "target") as? [String: Any?]
      let capabilities = value(target, "capabilities") as? [String: Any?]
      let none = RemoteTargetSnapshot.none.toDictionary()
      check(
        "theJsShapeNamesThePhaseAndTheTarget",
        shape.count == 8 && value(shape, "state") as? String == "connected"
          && value(target, "kind") as? String == "cast" && value(target, "id") as? String == "device-a"
          && value(target, "name") as? String == "Living room" && value(capabilities, "volume") as? Bool == true
          && value(shape, "reconnecting") as? Bool == false && shape.keys.contains("error") && value(shape, "error") == nil
          && none.count == 8 && value(none, "state") as? String == "none" && none.keys.contains("target")
          && value(none, "target") == nil
      )
    }

    hubCases()
    portCases()
    probeCases()
    fakeDeviceCases()

    // Asked back while a switch waited for its session's end, which never came: the port gave up with a
    // start failure, and the state claimed a new start the port no longer had.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      _ = hub.connect(deviceId: bedroom.id)
      _ = hub.connect(deviceId: livingRoom.id)
      port.emit("startFailed", livingRoom, error: "no end")
      let state = hub.snapshot
      check(
        "aSwitchBackWhoseEndNeverCameKeepsTheSessionWithTheCause",
        state.phase == .connected && state.target?.id == livingRoom.id && state.error == "no end"
      )
    }

    // The same once the old session said it was ending: the state stayed on that end, with the cause, for a session
    // that never ended.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      _ = hub.connect(deviceId: bedroom.id)
      port.emit("ending", livingRoom)
      _ = hub.connect(deviceId: livingRoom.id)
      port.emit("startFailed", livingRoom, error: "no end")
      let state = hub.snapshot
      check(
        "aSwitchBackAfterItsEndingWhoseEndNeverCameKeepsTheSessionWithTheCause",
        state.phase == .connected && state.target?.id == livingRoom.id && state.error == "no end"
      )
    }

    // A switch to another receiver once the old session said it was ending, that end never coming: the old session is
    // still there, yet the state stayed on its end, with volume and mute off.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom])
      let hub = connectedHub(port)
      _ = hub.connect(deviceId: bedroom.id)
      port.emit("ending", livingRoom)
      port.emit("startFailed", bedroom, error: "no end")
      let state = hub.snapshot
      check(
        "aSwitchAfterTheOldEndingWhoseEndNeverCameKeepsTheOldSession",
        state.phase == .connected && state.target?.id == livingRoom.id && state.error == "no end"
      )
    }

    if failures.isEmpty {
      print("PASS: remote target (" + String(cases) + " cases)")
    } else {
      failures.forEach { print("FAIL: " + $0) }
      exit(1)
    }
  }
}
