import Foundation

// What the output sheet draws, from the target state and from the screen that opened it, and what its
// controller asks the hub. The same cases as OutputSheetModelTest.kt and OutputSheetControllerTest.kt.
@main
enum OutputSheetTests {
  static var failures: [String] = []
  static var cases = 0
  static let livingRoom = TargetDevice(id: "device-a", name: "Living room", model: "Chromecast")
  static let bedroom = TargetDevice(id: "device-b", name: "bedroom", model: "Google TV Streamer")
  static let attic = TargetDevice(id: "device-c", name: "Attic speaker", model: "Google Home", videoOut: false)

  static func check(_ name: String, _ ok: Bool) {
    cases += 1
    if !ok { failures.append(name) }
  }

  final class Clock {
    private var now = 0.0
    private var tasks: [(id: Int, at: Double, run: () -> Void)] = []
    private var lastId = 0
    var pending: Int { tasks.count }

    var schedule: (Double, @escaping () -> Void) -> (() -> Void) {
      { delay, run in
        self.lastId += 1
        let id = self.lastId
        self.tasks.append((id, self.now + delay, run))
        return { self.tasks.removeAll { $0.id == id } }
      }
    }

    func advance(_ ms: Double) {
      now += ms
      while let index = tasks.firstIndex(where: { $0.at <= now }) {
        let task = tasks.remove(at: index)
        task.run()
      }
    }
  }

  static func input(
    snapshot: RemoteTargetSnapshot = .none, devices: [TargetDevice] = [livingRoom, bedroom, attic],
    playServices: PlayServicesStatus = .available, airPlay: AirPlayInput? = nil, playingHere: String? = nil
  ) -> OutputSheetInput {
    OutputSheetInput(
      snapshot: snapshot, devices: devices, discovering: true, searchTimedOut: false, playServices: playServices,
      airPlay: airPlay, thisDevice: .phone, playingHere: playingHere, receiverTitle: nil, showingList: false,
      draggedVolume: nil, requestedId: nil
    )
  }

  static func rows(_ state: OutputSheetState) -> [OutputRow] {
    if case let .list(rows) = state { return rows }
    return []
  }

  static func panel(_ state: OutputSheetState) -> ConnectedPanel? {
    if case let .connected(panel) = state { return panel }
    return nil
  }

  static func status(_ state: OutputSheetState, _ device: TargetDevice) -> DeviceStatus? {
    for row in rows(state) {
      if case let .device(id, _, _, status) = row, id == device.id { return status }
    }
    return nil
  }

  static func main() {
    modelCases()
    playOnCases()
    controllerCases()

    if failures.isEmpty {
      print("PASS: output sheet (" + String(cases) + " cases)")
    } else {
      failures.forEach { print("FAIL: " + $0) }
      exit(1)
    }
  }

  // A Jellyfin device is listed with the receivers under its client's name, survives missing Play Services, and its
  // panel can leave it playing.
  static func playOnCases() {
    let web = TargetDevice(
      id: "playon:web", name: "Browser", model: "Jellyfin Web", kind: RemoteTarget.kindPlayOn, volume: true
    )
    let row = OutputRow.playOnDevice(id: web.id, name: web.name, client: web.model, status: .idle)
    let listed = rows(outputSheetState(input(devices: [livingRoom, web])))
    check("aPlayOnDeviceSortsWithTheReceivers", listed.first == row && listed.count == 2 && row.key == "device:playon:web")
    check(
      "aPlayOnDeviceIsListedWithoutPlayServices",
      rows(outputSheetState(input(devices: [livingRoom, web], playServices: .missing)))
        == [.status(.playServicesMissing), row]
    )

    let connected = RemoteTargetSnapshot(
      phase: .connected, target: .of(web), reconnecting: false, error: nil, volume: 0.5
    )
    var shown = input(snapshot: connected, devices: [web])
    shown.receiverPlaying = true
    shown.canMute = false
    let play = panel(outputSheetState(shown))
    check(
      "aPlayOnPanelOffersStopAndDisconnect",
      play?.playOn == true && play?.canStop == true && play?.showsVolume == true && play?.canMute == false
    )
    let cast = RemoteTargetSnapshot(phase: .connected, target: .cast(livingRoom), reconnecting: false, error: nil)
    check("aCastPanelKeepsItsOneAction", panel(outputSheetState(input(snapshot: cast)))?.playOn == false)
    // A device with a pad or a field has its remote control row, whether or not it plays.
    var idle = input(snapshot: connected, devices: [web])
    idle.canSteer = true
    check("anIdleDeviceOffersItsRemoteControl", panel(outputSheetState(idle))?.offersPad == true)
    idle.receiverPlaying = true
    let playing = panel(outputSheetState(idle))
    check("aPlayingDeviceOffersItBesideRemote", playing?.offersPad == true && playing?.canStop == true)
    var bare = input(snapshot: connected, devices: [web])
    check("aDeviceWithNothingToSteerHasNoRow", panel(outputSheetState(bare))?.offersPad == false)
    bare = input(snapshot: cast, devices: [livingRoom])
    bare.canSteer = true
    check("aCastReceiverHasNoRemoteControlRow", panel(outputSheetState(bare))?.offersPad == false)
    let remoteKeys = ["Pad", "Up", "Down", "Left", "Right", "Select", "Back", "Home", "Menu", "Text", "Message", "Send"]
    check(
      "theRemoteTextsHaveTheirFallbacks",
      remoteKeys.allSatisfy { OutputPickerStrings.fallbacks["remote" + $0] != nil }
    )
    check("aDeviceGoneFromTheListReadsSo", failureCause(error: PlayOnTargetPort.deviceGone, code: nil) == .deviceGone)

    let clock = Clock()
    let hub = RemoteTargetHub()
    let port = FakeTargetPort(known: [web])
    hub.install(port)
    let controller = OutputSheetController(hub: hub, schedule: clock.schedule)
    var outputs: [OutputSheetOutput] = []
    controller.onOutput = { outputs.append($0) }
    controller.open()
    controller.tap(row)
    controller.pad()
    check("theRemoteControlRowAsksForIt", outputs == [.pad])
    outputs = []
    controller.disconnect()
    check("aPlayOnRowConnects", port.connects == [web])
    check("disconnectAsksNoStop", port.disconnects == [false] && outputs == [.dismiss])
  }

  static func modelCases() {
    // A row is drawn under its key, not its place: a receiver found during a press and sorted before the pressed one
    // must not take the tap, and AirPlay's own button must not be rebuilt each time a receiver comes or goes.
    do {
      let airPlay = AirPlayInput(activeRoute: nil)
      let before = rows(outputSheetState(input(devices: [livingRoom], airPlay: airPlay)))
      let after = rows(outputSheetState(input(devices: [livingRoom, attic], airPlay: airPlay)))
      let pressed = before.first { if case .device = $0 { return true } else { return false } }
      let moved = after.first { if case let .device(id, _, _, _) = $0 { return id == livingRoom.id } else { return false } }
      check(
        "aRowKeepsItsKeyWhenAReceiverSortsBeforeIt",
        pressed != nil && pressed?.key == moved?.key && before.last?.key == after.last?.key
          && Set(after.map(\.key)).count == after.count
      )
    }

    // A local order that ignores case: "bedroom" sorts between "Attic speaker" and "Living room".
    do {
      let rows = rows(outputSheetState(input(airPlay: AirPlayInput(activeRoute: nil))))
      check(
        "theListPutsTheDevicesByName",
        rows == [
          .device(id: "device-c", name: "Attic speaker", videoOut: false, status: .idle),
          .device(id: "device-b", name: "bedroom", videoOut: true, status: .idle),
          .device(id: "device-a", name: "Living room", videoOut: true, status: .idle),
          .airPlay(activeRoute: nil),
        ]
      )
    }

    // Discovery can drop the receiver a session is on: its row stays, with its status.
    do {
      let connecting = RemoteTargetSnapshot(
        phase: .connecting, target: .cast(livingRoom), reconnecting: false, error: nil
      )
      let rows = rows(outputSheetState(input(snapshot: connecting, devices: [bedroom])))
      check(
        "aTargetMissingFromDiscoveryKeepsItsRow",
        rows == [
          .thisDevice(kind: .phone, playing: nil),
          .device(id: "device-b", name: "bedroom", videoOut: true, status: .idle),
          .device(id: "device-a", name: "Living room", videoOut: true, status: .connecting),
        ]
      )
    }

    // A speaker draws as one: the panel takes the receiver's screen from discovery's record of it, and a
    // receiver discovery dropped draws as a TV.
    do {
      func connected(to device: TargetDevice) -> RemoteTargetSnapshot {
        RemoteTargetSnapshot(phase: .connected, target: .cast(device), reconnecting: false, error: nil, volume: 0.5)
      }
      let speaker = panel(outputSheetState(input(snapshot: connected(to: attic))))?.videoOut
      let tv = panel(outputSheetState(input(snapshot: connected(to: livingRoom))))?.videoOut
      let unlisted = panel(outputSheetState(input(snapshot: connected(to: attic), devices: [livingRoom])))?.videoOut
      check("thePanelKnowsASpeakerByItsRecord", speaker == false && tv == true && unlisted == true)
    }

    // iOS mutes the receiver itself, which takes nothing playing; Android mutes the stream and waits for one.
    do {
      let connected = RemoteTargetSnapshot(
        phase: .connected, target: .cast(livingRoom), reconnecting: false, error: nil, volume: 0.5
      )
      check("theDeviceMuteNeedsNothingPlaying", panel(outputSheetState(input(snapshot: connected)))?.canMute == true)
    }

    // A suspended session is still the receiver's: its panel stays, reading Reconnecting, while the SDK reaches it
    // again, instead of a list whose Cancel would end it (bench 05/11, iOS back from the background).
    do {
      let reconnecting = RemoteTargetSnapshot(
        phase: .connecting, target: .cast(livingRoom), reconnecting: true, error: nil, volume: 0.5
      )
      var playing = input(snapshot: reconnecting)
      playing.receiverPlaying = true
      let shown = panel(outputSheetState(playing))
      check(
        "aReconnectingTargetKeepsItsPanel",
        shown?.target.id == "device-a" && shown?.reconnecting == true && shown?.canStop == true
      )
    }

    // The hub sends no volume or mute until the session is back: the row stays, held still, so the panel keeps its
    // height and offers nothing that would do nothing.
    do {
      let reconnecting = RemoteTargetSnapshot(
        phase: .connecting, target: .cast(livingRoom), reconnecting: true, error: nil, volume: 0.5
      )
      let shown = panel(outputSheetState(input(snapshot: reconnecting)))
      check(
        "aReconnectingPanelHoldsItsVolumeStill",
        shown?.showsVolume == true && shown?.canSetVolume == false && shown?.canMute == false
      )
    }

    // Another receiver asked for while the session reconnects is a switch away from a session no receiver hears: its
    // end, a stop, would be lost as the Stop was (iPhone, Wi-Fi cut, 14/11). "Change" waits for the session, greyed.
    do {
      let reconnecting = RemoteTargetSnapshot(
        phase: .connecting, target: .cast(livingRoom), reconnecting: true, error: nil, volume: 0.5
      )
      let connected = RemoteTargetSnapshot(
        phase: .connected, target: .cast(livingRoom), reconnecting: false, error: nil, volume: 0.5
      )
      check(
        "aReconnectingPanelOffersNoChange",
        panel(outputSheetState(input(snapshot: reconnecting)))?.canChange == false
          && panel(outputSheetState(input(snapshot: connected)))?.canChange == true
      )
    }

    // Over a receiver that plays, outside the player, this phone's row offers to take the video over where it is.
    do {
      let connected = RemoteTargetSnapshot(
        phase: .connected, target: .cast(livingRoom), reconnecting: false, error: nil, volume: 0.5
      )
      func continueHere(
        playing: Bool, handOff: Bool, goesOnHere: Bool? = nil, playingHere: String? = nil,
        snapshot: RemoteTargetSnapshot? = nil
      ) -> Bool? {
        var list = input(snapshot: snapshot ?? connected)
        list.playingHere = playingHere
        list.receiverPlaying = playing
        list.receiverGoesOnHere = goesOnHere ?? playing
        list.showingList = true
        list.handOff = handOff
        if case let .thisDevice(_, _, continueHere) = rows(outputSheetState(list)).first { return continueHere }
        return nil
      }
      check(
        "thisDeviceOffersToContinueWhileTheReceiverPlays",
        continueHere(playing: true, handOff: false) == true && continueHere(playing: false, handOff: false) == false
          && continueHere(playing: true, handOff: true) == false
      )
      // Music, live TV and media another sender loaded stay on the receiver: the row offers nothing to take over.
      check(
        "thisDeviceOffersNothingOfWhatStaysOnTheReceiver",
        continueHere(playing: true, handOff: false, goesOnHere: false) == false
      )
      // Music plays on this phone: its row says so and only stops the receiver, as before.
      check(
        "musicPlayingHereKeepsTheRowAStop",
        continueHere(playing: true, handOff: false, playingHere: "Lever du jour") == false
      )
      // A receiver stopped from the TV keeps its media with nothing playing, and a suspended session holds its last
      // status while it reconnects: neither offers Continue here.
      let reconnecting = RemoteTargetSnapshot(
        phase: .connecting, target: .cast(livingRoom), reconnecting: true, error: nil, volume: 0.5
      )
      check(
        "aStoppedOrReconnectingReceiverOffersNothing",
        continueHere(playing: false, handOff: false, goesOnHere: true) == false
          && continueHere(playing: true, handOff: false, goesOnHere: true, snapshot: reconnecting) == false
      )
    }

    // The hand-off waits for the session to be back: a reconnecting receiver takes no item.
    do {
      let reconnecting = RemoteTargetSnapshot(
        phase: .connecting, target: .cast(livingRoom), reconnecting: true, error: nil, volume: 0.5
      )
      let connected = RemoteTargetSnapshot(
        phase: .connected, target: .cast(livingRoom), reconnecting: false, error: nil, volume: 0.5
      )
      var held = input(snapshot: reconnecting)
      held.handOff = true
      var back = input(snapshot: connected)
      back.handOff = true
      check(
        "noHandOffWhileReconnecting",
        panel(outputSheetState(held))?.canHandOff == false && panel(outputSheetState(back))?.canHandOff == true
      )
    }

    // A suspended session loses its media client until it resumes, and the resumed client reports nothing until the
    // receiver sends: the last status heard stands in meanwhile, until the receiver reports again or the session ends.
    do {
      var heard = LastHeardStatus<String>()
      heard.hold("playing")
      let suspended = heard.read(nil)
      let reported = heard.read("paused")
      heard.forget()
      check(
        "aSuspendedSessionReadsItsLastStatusUntilTheReceiverReports",
        suspended == "playing" && reported == "paused" && heard.read(nil) == nil
      )
    }

    // Resumed, the client may not have reported when the session is suspended again: the status from the first
    // suspension still stands.
    do {
      var heard = LastHeardStatus<String>()
      heard.hold("playing")
      heard.hold(nil)
      check("aSecondSuspensionBeforeAnyReportKeepsTheStatus", heard.read(nil) == "playing")
    }

    do {
      let missing = rows(outputSheetState(input(devices: [], playServices: .missing)))
      let outdated = rows(outputSheetState(input(devices: [], playServices: .updateRequired)))
      check(
        "missingPlayServicesSaySoInsteadOfSearching",
        missing.last == .status(.playServicesMissing) && outdated.last == .status(.playServicesUpdate) && missing.count == 1
      )
    }

    // The row is there when a tap does something. With no receiver a tap could only close the sheet, even over
    // something playing here or a failed connection: the list holds the receivers alone.
    do {
      let failed = RemoteTargetSnapshot(
        phase: .none, target: nil, reconnecting: false, error: GoogleCastTargetPort.receiverGone,
        failedTarget: .cast(livingRoom)
      )
      let sheets = [input(), input(playingHere: "Big Buck Bunny"), input(snapshot: failed)]
      check(
        "withoutAReceiverThereIsNoRowForThisDevice",
        sheets.allSatisfy { sheet in
          !rows(outputSheetState(sheet)).contains { if case .thisDevice = $0 { return true } else { return false } }
        }
      )
    }

    // A receiver reached or held gives the row something to do, stop it or take its video over: it comes first again.
    do {
      let first = [TargetPhase.connecting, .connected].map { phase in
        var sheet = input(snapshot: RemoteTargetSnapshot(phase: phase, target: .cast(livingRoom), reconnecting: false, error: nil))
        sheet.showingList = true
        return rows(outputSheetState(sheet)).first
      }
      check(
        "aReceiverBringsBackTheRowForThisDevice",
        first == [.thisDevice(kind: .phone, playing: nil), .thisDevice(kind: .phone, playing: nil)]
      )
    }

    // The port's own refusals by their message, the SDK's by GCKErrorCode; anything else keeps its message.
    do {
      let network = [1, 2, 14, 17, 92].allSatisfy { (code: Int) in
        failureCause(error: "Cast error \(code)", code: code) == .network
      }
      let receiver = [20, 21, 104].allSatisfy { (code: Int) in
        failureCause(error: "Cast error \(code)", code: code) == .receiverUnavailable
      }
      check(
        "failureCausesMapToTheirFamilies",
        failureCause(error: GoogleCastTargetPort.receiverGone, code: nil) == .deviceGone
          && failureCause(error: FakeCastDevices.notOnTheBench, code: nil) == .deviceGone
          && failureCause(error: GoogleCastTargetPort.startRefused, code: nil) == .receiverUnavailable
          && failureCause(error: GoogleCastTargetPort.endRefused, code: nil) == .receiverUnavailable
          && failureCause(error: GoogleCastTargetPort.disconnectRefused, code: nil)
            == .other(GoogleCastTargetPort.disconnectRefused)
          && network && receiver
          && failureCause(error: "Cast error 30", code: 30) == .other("Cast error 30")
      )
    }

    // An end the SDK took and never gave: it lost the receiver, so the row reads the connection lost (Chromecast
    // unplugged, 15/11).
    check(
      "anEndTheSdkNeverGaveReadsAsALostConnection",
      failureCause(error: GoogleCastTargetPort.endNeverCame, code: nil) == .network
    )

    // The SDK rejoining a session whose receiver app is gone: relaunched after the Chromecast restarted, the row read
    // "could not start" for a connection nobody asked (GCKError 106, bench, 15/11). That connection was lost.
    do {
      let rejoined = [105, 106, 107].allSatisfy { (code: Int) in
        failureCause(error: "Cast error \(code)", code: code) == .network
      }
      check("aReceiverAppGoneWhenRejoinedReadsAsALostConnection", rejoined)
    }

    // A cause outside the families reads as a failed connection: the SDK's own text, untranslated and with its
    // code, is for the log.
    check(
      "anUnknownCauseReadsAsAFailedConnection",
      OutputPickerStrings(["failed": "La connexion a échoué"]).cause(.other("com.google.GCKError 5")) == "La connexion a échoué"
        && OutputPickerStrings().cause(.other("")) == "The connection failed"
    )

  }

  static func controllerCases() {
    let livingRoom = TargetDevice(id: "device-a", name: "Living room")
    let bedroom = TargetDevice(id: "device-b", name: "Bedroom")

    func sheet(
      _ port: FakeTargetPort, clock: Clock, receiverTitle: String? = "Big Buck Bunny", receiverPlaying: Bool? = nil,
      outputs: @escaping (OutputSheetOutput) -> Void = { _ in }
    ) -> OutputSheetController {
      let hub = RemoteTargetHub()
      hub.install(port)
      let sheet = OutputSheetController(hub: hub, schedule: clock.schedule)
      let playing = receiverPlaying ?? (receiverTitle != nil)
      sheet.environment = OutputSheetEnvironment(
        receiverTitle: receiverTitle, receiverPlaying: playing, receiverGoesOnHere: playing
      )
      sheet.onOutput = outputs
      sheet.open()
      return sheet
    }

    func port() -> FakeTargetPort { FakeTargetPort(known: [livingRoom, bedroom], listsOnDiscovery: true) }

    func deviceRow(_ sheet: OutputSheetController, _ device: TargetDevice) -> OutputRow {
      rows(sheet.state).first { if case let .device(id, _, _, _) = $0 { return id == device.id } else { return false } }
        ?? .status(.searching)
    }

    // Opened from the player, the connection the sheet asks for hands the video off, once, instead of drawing the panel.
    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      sheet.environment.handOff = true
      sheet.tap(deviceRow(sheet, livingRoom))
      port.emit("started", livingRoom)
      port.events?.volumeChanged(level: 0.5, muted: false)
      check("aConnectionMadeFromThePlayerHandsOff", outputs == [.handOff])
    }

    // Opened from the player over a receiver already connected, the panel offers to play there.
    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      sheet.environment.handOff = true
      port.emit("started", livingRoom)
      let offered = panel(sheet.state)?.canHandOff == true
      sheet.handOff()
      check("aConnectedTargetOffersTheHandOffInThePanel", offered && outputs == [.handOff])
    }

    // Opened anywhere else, the same connection draws the panel and hands nothing off.
    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      sheet.tap(deviceRow(sheet, livingRoom))
      port.emit("started", livingRoom)
      let shown = panel(sheet.state)
      check(
        "outsideThePlayerNothingHandsOff",
        shown?.target.id == "device-a" && shown?.canHandOff == false && outputs.isEmpty
      )
    }

    // A failure is read once: the sheet that showed it clears it on closing, and the next one opens clean.
    do {
      let port = port()
      let hub = RemoteTargetHub()
      hub.install(port)
      func opened() -> OutputSheetController {
        let sheet = OutputSheetController(hub: hub, schedule: Clock().schedule)
        sheet.environment = OutputSheetEnvironment(receiverTitle: nil, receiverPlaying: false)
        sheet.open()
        return sheet
      }
      let first = opened()
      port.emit("startFailed", bedroom, error: "timeout")
      var shown = false
      if case .failed = status(first.state, bedroom) { shown = true }
      first.close()
      check(
        "closingTheSheetClearsTheFailureItShowed",
        shown && hub.snapshot.error == nil && status(opened().state, bedroom) == .idle
      )
    }

    do {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      sheet.tap(deviceRow(sheet, bedroom))
      let connecting = status(sheet.state, bedroom)
      sheet.cancel()
      check(
        "aConnectingTargetShowsItsIndicatorAndCancel",
        port.connects == [bedroom] && connecting == .connecting && port.disconnects == [true]
      )
    }

    do {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      let connectedTo = panel(sheet.state)?.target.id
      sheet.change()
      let listed = status(sheet.state, livingRoom)
      sheet.tap(deviceRow(sheet, bedroom))
      // The hub ends the first session before the second starts: the sheet only asks for the receiver.
      check(
        "aConnectedTargetShowsThePanelAndChangeShowsTheList",
        connectedTo == "device-a" && listed == .connected && port.connects == [bedroom]
          && status(sheet.state, bedroom) == .connecting
      )
    }

    do {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      port.events?.sessionEvent("ended", device: livingRoom, error: "Cast error 1", code: 1)
      check("aLostTargetShowsItsCauseOnItsRow", status(sheet.state, livingRoom) == .failed(.network))
      sheet.tap(deviceRow(sheet, livingRoom))
      check(
        "aRetryClearsTheError", status(sheet.state, livingRoom) == .connecting && port.connects == [livingRoom]
      )
    }

    // The receiver's row once its session ends on `code`, after `before` (each an event of that receiver).
    func statusAfter(_ before: [String], end: String = "ended", code: Int = 30) -> DeviceStatus? {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      before.forEach { port.emit($0, livingRoom) }
      port.events?.sessionEvent(end, device: livingRoom, error: "Cast error \(code)", code: code)
      return status(sheet.state, livingRoom)
    }

    // A receiver lost once its session was up reads as lost whatever the code: on Android the receiver app quit ends
    // it with a code the SDK does not document, and the row read "The connection failed" (bench, 03/12). 21 says the
    // app is not running, which reads as "could not start" for a session already up. The SDK announces an end it
    // takes on an error too (willEndCastSession).
    check(
      "aReceiverLostOnceConnectedReadsAsLost",
      statusAfter(["started"]) == .failed(.network) && statusAfter(["started", "suspended"]) == .failed(.network)
        && statusAfter(["started"], code: 21) == .failed(.network) && statusAfter(["started", "ending"]) == .failed(.network)
    )

    // Its queue over, a receiver closes its app on its own after a while: its row goes back to idle, with no line.
    // One lost while it plays still reads as lost.
    do {
      func endAfter(playing: [Bool]) -> DeviceStatus? {
        let port = port()
        let hub = RemoteTargetHub()
        hub.install(port)
        let sheet = OutputSheetController(hub: hub, schedule: Clock().schedule)
        sheet.open()
        port.emit("started", livingRoom)
        playing.forEach { hub.mediaChanged(playing: $0) }
        port.events?.sessionEvent("ended", device: livingRoom, error: "Cast error 21", code: 21)
        return status(sheet.state, livingRoom)
      }
      check("aReceiverThatPlayedNothingClosesWithoutALine", endAfter(playing: [true, false]) == .idle)
      check("aReceiverLostWhilePlayingStillReadsAsLost", endAfter(playing: [true]) == .failed(.network))
    }

    do {
      let failed = DeviceStatus.failed(.other("Cast error 30"))
      // Tried again after a loss.
      let lostPort = port()
      let retried = sheet(lostPort, clock: Clock())
      lostPort.emit("started", livingRoom)
      lostPort.events?.sessionEvent("ended", device: livingRoom, error: "Cast error 30", code: 30)
      retried.tap(deviceRow(retried, livingRoom))
      lostPort.events?.sessionEvent("startFailed", device: livingRoom, error: "Cast error 30", code: 30)
      // A Change whose receiver never answers, while the one it leaves was up.
      let switching = port()
      let list = sheet(switching, clock: Clock())
      switching.emit("started", livingRoom)
      list.change()
      list.tap(deviceRow(list, bedroom))
      switching.events?.sessionEvent("startFailed", device: bedroom, error: "Cast error 30", code: 30)
      check(
        "aConnectionThatNeverTookStillReadsAsFailed",
        statusAfter(["starting"], end: "startFailed") == failed && statusAfter(["starting"]) == failed
          && statusAfter(["starting", "ending"]) == failed
          && status(retried.state, livingRoom) == failed && status(list.state, bedroom) == failed
      )
    }

    do {
      let port = FakeTargetPort(listsOnDiscovery: true)
      let clock = Clock()
      let sheet = sheet(port, clock: clock)
      let searching = rows(sheet.state).last
      clock.advance(RemoteTargetConstants.outputSearchTimeoutMs)
      let nothing = rows(sheet.state).last
      port.discover([bedroom])
      let devices = rows(sheet.state).filter { if case .device = $0 { return true } else { return false } }
      let statuses = rows(sheet.state).filter { if case .status = $0 { return true } else { return false } }
      check(
        "noDeviceAfterTheTimeoutSaysSo",
        searching == .status(.searching) && nothing == .status(.noDevices) && devices.count == 1 && statuses.isEmpty
      )
    }

    do {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      port.events?.volumeChanged(level: 0.3, muted: false)
      let fromTheTv = panel(sheet.state)?.volume
      sheet.dragVolume(0.7)
      port.events?.volumeChanged(level: 0.5, muted: false)
      check(
        "aVolumeFromTheTvMovesTheSliderUnlessItIsDragged",
        fromTheTv == 0.3 && panel(sheet.state)?.volume == 0.7 && port.volumes.isEmpty
      )
    }

    do {
      let port = port()
      let clock = Clock()
      let sheet = sheet(port, clock: clock)
      port.emit("started", livingRoom)
      port.events?.volumeChanged(level: 0.3, muted: false)
      sheet.releaseVolume(0.62)
      port.events?.volumeChanged(level: 0.3, muted: false)
      let beforeTheEcho = panel(sheet.state)?.volume
      port.events?.volumeChanged(level: 0.6, muted: false)
      let echoed = panel(sheet.state)?.volume
      sheet.releaseVolume(0.9)
      clock.advance(RemoteTargetConstants.volumeSettleMs)
      // No echo within the settle time: the slider goes back to what the receiver says.
      check(
        "aReleasedSliderHoldsItsValueUntilTheReceiverEchoesIt",
        port.volumes == [0.62, 0.9] && beforeTheEcho == 0.62 && echoed == 0.6 && panel(sheet.state)?.volume == 0.6
      )
    }

    // The system can take a touch back without the slider hearing its end (a slow drag in the iOS sheet,
    // 04/11): a slider left still that long is sent as if released.
    do {
      let port = port()
      let clock = Clock()
      let sheet = sheet(port, clock: clock)
      port.emit("started", livingRoom)
      port.events?.volumeChanged(level: 0.3, muted: false)
      sheet.dragVolume(0.4)
      sheet.dragVolume(0.45)
      clock.advance(RemoteTargetConstants.volumeDragRestMs - 1)
      let beforeTheRest = port.volumes
      clock.advance(1)
      check("aSliderLeftStillIsSentAsReleased", beforeTheRest.isEmpty && port.volumes == [0.45])
    }

    do {
      let port = port()
      let clock = Clock()
      let sheet = sheet(port, clock: clock)
      port.emit("started", livingRoom)
      port.events?.volumeChanged(level: 0.3, muted: false)
      sheet.dragVolume(0.4)
      sheet.releaseVolume(0.4)
      clock.advance(RemoteTargetConstants.volumeDragRestMs)
      check("aReleasedSliderIsSentOnce", port.volumes == [0.4])
    }

    // The view still holds its drag when the rest sends it: the release it sends after asks nothing more.
    do {
      let port = port()
      let clock = Clock()
      let sheet = sheet(port, clock: clock)
      port.emit("started", livingRoom)
      port.events?.volumeChanged(level: 0.3, muted: false)
      sheet.dragVolume(0.45)
      clock.advance(RemoteTargetConstants.volumeDragRestMs)
      sheet.releaseVolume(0.45)
      check("aSliderReleasedAfterItsRestIsSentOnce", port.volumes == [0.45])
    }

    // A port can refuse inside connect, as a disabled route does: the asked row shows the failure, not a wait.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom], listsOnDiscovery: true, refuses: [bedroom.id])
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      sheet.change()
      sheet.tap(deviceRow(sheet, bedroom))
      var failed = false
      if case .failed = status(sheet.state, bedroom) { failed = true }
      check("aSwitchRefusedAtOnceShowsItsFailure", failed)
    }

    // The same refusal again: the row reads the failure again, not a connection that never ends, whose Cancel would
    // stop the receiver that plays.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom], listsOnDiscovery: true, refuses: [bedroom.id])
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      sheet.change()
      sheet.tap(deviceRow(sheet, bedroom))
      sheet.tap(deviceRow(sheet, bedroom))
      var failed = false
      if case .failed = status(sheet.state, bedroom) { failed = true }
      check("aSwitchRefusedTwiceShowsItsFailureAgain", failed)
    }

    // The failure an earlier refusal left is not the answer to the next request: a report of the session that holds,
    // before it ends for the switch, leaves the row waiting, and the panel comes back once the receiver connects.
    do {
      let port = FakeTargetPort(known: [livingRoom, bedroom], listsOnDiscovery: true, refuses: [bedroom.id])
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      sheet.change()
      sheet.tap(deviceRow(sheet, bedroom))
      port.refuses = []
      sheet.tap(deviceRow(sheet, bedroom))
      port.events?.volumeChanged(level: 0.4, muted: false)
      let waiting = status(sheet.state, bedroom)
      port.emit("ending", livingRoom)
      port.emit("ended", livingRoom)
      port.emit("started", bedroom)
      check(
        "aRequestAfterARefusalIsNotAnsweredByThatRefusal",
        waiting == .connecting && panel(sheet.state)?.target.id == bedroom.id
      )
    }

    // The receiver's media can come without a title: it still plays, so the stop and the remote stay.
    do {
      let port = port()
      let sheet = sheet(port, clock: Clock(), receiverTitle: nil, receiverPlaying: true)
      port.emit("started", livingRoom)
      check(
        "aReceiverPlayingWithoutATitleCanStillBeStopped",
        panel(sheet.state)?.canStop == true && panel(sheet.state)?.receiverTitle == nil
      )
    }

    // Back to the receiver a switch was leaving: the asked one goes back to idle.
    do {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      sheet.change()
      sheet.tap(deviceRow(sheet, bedroom))
      let asked = status(sheet.state, bedroom)
      sheet.tap(deviceRow(sheet, livingRoom))
      sheet.change()
      check(
        "goingBackDuringASwitchForgetsTheAskedReceiver", asked == .connecting && status(sheet.state, bedroom) == .idle
      )
    }

    // Discovery can lose the receiver a switch leaves: going back to it is refused, and the switch goes on.
    do {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      sheet.change()
      sheet.tap(deviceRow(sheet, bedroom))
      port.discover([bedroom])
      sheet.tap(deviceRow(sheet, livingRoom))
      check("aSwitchGoesOnWhenTheReceiverItLeavesIsLost", status(sheet.state, bedroom) == .connecting)
    }

    // Asked for again once its session is ending, the receiver a switch leaves waits for that end: its row shows the
    // request meanwhile.
    do {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      sheet.change()
      sheet.tap(deviceRow(sheet, bedroom))
      port.emit("ending", livingRoom)
      sheet.tap(deviceRow(sheet, livingRoom))
      check(
        "goingBackOnceTheSessionIsEndingShowsTheRequest",
        status(sheet.state, livingRoom) == .connecting && status(sheet.state, bedroom) == .idle
      )
    }

    // Discovery can lose the receiver that holds the session; its row still leads back to its panel.
    do {
      let port = port()
      let sheet = sheet(port, clock: Clock())
      port.emit("started", livingRoom)
      sheet.change()
      port.discover([bedroom])
      sheet.tap(deviceRow(sheet, livingRoom))
      check("theConnectedRowLeadsBackToItsPanelOnceDiscoveryLostIt", panel(sheet.state)?.target.id == livingRoom.id)
    }

    do {
      let port = port()
      let sheet = sheet(port, clock: Clock(), receiverTitle: nil)
      port.emit("started", livingRoom)
      let canStop = panel(sheet.state)?.canStop
      sheet.stop()
      check("withNothingOnTheReceiverTheEndActionDisconnects", canStop == false && port.disconnects == [true])
    }

    // Stopped or disconnected, the sheet closes, as the Cast SDK's dialog does: left open on the list, a tap meant for
    // the sheet's next screen would pick a receiver.
    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      port.emit("started", livingRoom)
      sheet.stop()
      check("theEndActionClosesTheSheet", port.disconnects == [true] && outputs == [.dismiss])
    }

    // While the receiver plays, outside the player, this phone takes its video over where it is: JS reads the
    // receiver before it stops it, so the sheet stops nothing itself.
    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      port.emit("started", livingRoom)
      sheet.change()
      if let first = rows(sheet.state).first { sheet.tap(first) }
      check("thisDeviceWhileTheReceiverPlaysContinuesHere", port.disconnects.isEmpty && outputs == [.playHere])
    }

    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock(), receiverTitle: nil) { outputs.append($0) }
      port.emit("started", livingRoom)
      sheet.change()
      if let first = rows(sheet.state).first { sheet.tap(first) }
      check("thisDeviceWithNothingOnTheReceiverStopsIt", port.disconnects == [true] && outputs == [.dismiss])
    }

    // Music, live TV and media another sender loaded stay on the receiver: this phone stops it, as before.
    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      sheet.environment.receiverGoesOnHere = false
      port.emit("started", livingRoom)
      sheet.change()
      if let first = rows(sheet.state).first { sheet.tap(first) }
      check("thisDeviceWithMusicOnTheReceiverStopsIt", port.disconnects == [true] && outputs == [.dismiss])
    }

    // In the player, the phone already has its video: this phone stops the receiver, as before.
    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      sheet.environment.handOff = true
      port.emit("started", livingRoom)
      sheet.change()
      if let first = rows(sheet.state).first { sheet.tap(first) }
      check("inThePlayerThisDeviceStillStopsTheReceiver", port.disconnects == [true] && outputs == [.dismiss])
    }

    // Tapping this device while connecting drops the awaited receiver so a closing hand-off does not follow it.
    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      sheet.environment.handOff = true
      sheet.tap(deviceRow(sheet, bedroom))
      let awaited = sheet.awaitedReceiver
      if let first = rows(sheet.state).first { sheet.tap(first) }
      check(
        "thisDeviceWhileConnectingClearsAwaitedReceiver",
        awaited == bedroom.id && sheet.awaitedReceiver == nil && port.disconnects == [true] && outputs == [.dismiss]
      )
    }

    do {
      let port = port()
      var outputs: [OutputSheetOutput] = []
      let sheet = sheet(port, clock: Clock()) { outputs.append($0) }
      port.emit("started", livingRoom)
      sheet.change()
      sheet.tap(deviceRow(sheet, bedroom))
      let awaited = sheet.awaitedReceiver
      sheet.stop()
      check(
        "stopClearsAwaitedReceiver",
        awaited == bedroom.id && sheet.awaitedReceiver == nil && port.disconnects == [true] && outputs == [.dismiss]
      )
    }

    do {
      let port = port()
      let clock = Clock()
      let sheet = sheet(port, clock: clock)
      let open = port.discovering
      sheet.close()
      check("closingTheSheetStopsDiscovery", open && !port.discovering && clock.pending == 0)
    }

  }
}
