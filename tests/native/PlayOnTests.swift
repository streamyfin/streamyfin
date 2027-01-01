import Foundation

// Play On: the port of the Jellyfin devices, the port that holds it beside the Cast one, on the real hub with a
// fake Cast port, and the engine that shows what JS publishes. The same cases as the Kotlin half.
@main
enum PlayOnTests {
  static var failures: [String] = []
  static var cases = 0

  static func check(_ name: String, _ ok: Bool) {
    cases += 1
    if !ok { failures.append(name) }
  }

  static let tv = TargetDevice(id: "cast-a", name: "Cast TV")
  static let web = TargetDevice(id: "playon:web", name: "Browser", model: "Jellyfin Web", kind: RemoteTarget.kindPlayOn)
  static let box = TargetDevice(id: "playon:box", name: "Box", kind: RemoteTarget.kindPlayOn, volume: false)

  final class Clock {
    private(set) var now = 0.0
    private var tasks: [(id: Int, at: Double, run: () -> Void)] = []
    private var lastId = 0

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

  /// The hub as installDefault sets it up, with what JS would hear.
  final class Bench {
    let clock = Clock()
    let cast = FakeTargetPort(known: [PlayOnTests.tv])
    let playOn = PlayOnTargetPort()
    let hub = RemoteTargetHub()
    var sent: [[String: Any]] = []
    var deviceIds: [String?] = []

    init(withCast: Bool = true) {
      hub.schedule = clock.schedule
      hub.install(CombinedTargetPort(cast: withCast ? cast : nil, playOn: playOn, schedule: clock.schedule))
      playOn.onAction = { [unowned self] deviceId, action in
        deviceIds.append(deviceId)
        sent.append(action.body)
      }
      playOn.setDevices([PlayOnTests.web, PlayOnTests.box])
    }

    var types: [String] { sent.compactMap { $0["type"] as? String } }
    var target: String? { hub.snapshot.target?.id }
    var phase: TargetPhase { hub.snapshot.phase }

    func connectCast() {
      _ = hub.connect(deviceId: PlayOnTests.tv.id)
      cast.emit("starting", PlayOnTests.tv)
      cast.emit("started", PlayOnTests.tv)
    }
  }

  static func main() {
    portCases()
    combinedCases()
    engineCases()
    holderCases()

    if failures.isEmpty {
      print("PASS: play on (" + String(cases) + " cases)")
    } else {
      failures.forEach { print("FAIL: " + $0) }
      exit(1)
    }
  }

  static func portCases() {
    // Play On works without the Cast SDK, and nothing is dialled: connected at once.
    do {
      let bench = Bench(withCast: false)
      check("theListHasTheDevicesWithoutCast", bench.hub.devices == [web, box])
      check("aConnectionIsUpAtOnce", bench.hub.connect(deviceId: web.id) && bench.phase == .connected)
      check(
        "theTargetIsAPlayOnOne",
        bench.hub.snapshot.target == RemoteTarget(kind: "playon", id: web.id, name: "Browser", volume: true)
      )
      bench.hub.disconnect(stopPlayback: false)
      check("disconnectLeavesTheDevicePlaying", bench.phase == .none && !bench.types.contains("stop"))
      _ = bench.hub.connect(deviceId: box.id)
      check("aDeviceWithoutVolumeSaysSo", bench.hub.snapshot.target?.volume == false)
      bench.hub.disconnect(stopPlayback: true)
      check("aStopIsSentToTheDeviceItStops", bench.types.last == "stop" && bench.deviceIds.last == box.id)
    }

    // Looking is asked of JS, and said again to a JS that starts listening while someone looks.
    do {
      let bench = Bench(withCast: false)
      bench.hub.startDiscovery(owner: "sheet")
      check("discoveryIsAskedOfJs", bench.sent.last?["active"] as? Bool == true && bench.deviceIds == [nil])
      var heard = 0
      bench.playOn.onAction = { _, _ in heard += 1 }
      check("aLateListenerHearsTheDiscovery", heard == 1)
    }

    // The device JS no longer finds ends the session as a lost one.
    do {
      let bench = Bench(withCast: false)
      _ = bench.hub.connect(deviceId: web.id)
      bench.playOn.end(deviceId: box.id, error: "gone")
      check("anotherDevicesEndIsIgnored", bench.phase == .connected)
      bench.playOn.end(deviceId: web.id, error: "gone")
      check("aDeviceGoneIsLost", bench.phase == .none && bench.hub.snapshot.lost)
    }

    // The level is the one JS read, of the connected device only.
    do {
      let bench = Bench(withCast: false)
      _ = bench.hub.connect(deviceId: web.id)
      bench.playOn.reportVolume(deviceId: box.id, level: 0.9, muted: true)
      bench.playOn.reportVolume(deviceId: web.id, level: 0.4, muted: false)
      check("theLevelIsTheTargets", bench.hub.snapshot.volume == 0.4 && !bench.hub.snapshot.muted)
      bench.hub.setVolume(0.7)
      check("aLevelSetGoesToJs", bench.sent.last?["level"] as? Double == 0.7)
      bench.hub.setMuted(true)
      check("aMuteGoesToJs", bench.sent.last?["muted"] as? Bool == true)
    }

    // From one Jellyfin device to another, the one left keeps playing.
    do {
      let bench = Bench(withCast: false)
      _ = bench.hub.connect(deviceId: web.id)
      _ = bench.hub.connect(deviceId: box.id)
      check("aSwitchBetweenDevicesLeavesTheFirstPlaying", bench.target == box.id && !bench.types.contains("stop"))
    }
  }

  static func combinedCases() {
    do {
      let bench = Bench()
      check("bothKindsAreOneList", bench.hub.devices == [tv, web, box])
    }

    // Cast to Play On: the Cast session ends as on a Cast switch, and the device starts after that end.
    do {
      let bench = Bench()
      bench.connectCast()
      _ = bench.hub.connect(deviceId: web.id)
      check("theCastSessionIsStoppedFirst", bench.cast.disconnects == [true] && bench.target == tv.id)
      bench.cast.emit("ending", tv)
      bench.cast.emit("ended", tv)
      check("theDeviceStartsAfterTheEnd", bench.target == web.id && bench.phase == .connected)
      bench.hub.setVolume(0.3)
      check("volumeFollowsTheHolder", bench.cast.volumes.isEmpty && bench.types.last == "volume")
      bench.cast.events?.volumeChanged(level: 0.9, muted: false)
      check("aLevelOfTheLeftKindIsNotHeard", bench.hub.snapshot.volume == nil)
    }

    // Play On to Cast: the Jellyfin device keeps playing.
    do {
      let bench = Bench()
      _ = bench.hub.connect(deviceId: web.id)
      _ = bench.hub.connect(deviceId: tv.id)
      check("theDeviceLeftIsNotStopped", !bench.types.contains("stop") && bench.cast.connects == [tv])
      bench.cast.emit("starting", tv)
      bench.cast.emit("started", tv)
      check("theCastSessionHolds", bench.target == tv.id && bench.phase == .connected)
      bench.hub.setVolume(0.3)
      check("volumeGoesToCast", bench.cast.volumes == [0.3])
    }

    // Asked before the SDK started a session, the Cast port answers with an end that names no device.
    do {
      let bench = Bench()
      _ = bench.hub.connect(deviceId: tv.id)
      _ = bench.hub.connect(deviceId: web.id)
      bench.cast.emit("ended", nil)
      check("anUnnamedEndLeadsToTheDeviceAsked", bench.target == web.id && bench.phase == .connected)
    }

    // A Cast session already over still answers a disconnect: that end is not the device's.
    do {
      let bench = Bench()
      bench.connectCast()
      bench.cast.emit("ended", tv)
      _ = bench.hub.connect(deviceId: web.id)
      bench.cast.emit("ended", nil)
      check("aStaleEndDoesNotEndTheDevice", bench.target == web.id && bench.phase == .connected)
    }

    // The receiver being left asked again: it starts anew once its end has come.
    do {
      let bench = Bench()
      bench.connectCast()
      _ = bench.hub.connect(deviceId: web.id)
      _ = bench.hub.connect(deviceId: tv.id)
      bench.cast.emit("ended", tv)
      check("askedBackStartsAnew", bench.cast.connects == [tv, tv] && bench.phase == .connecting)
      check("askedBackWaitsAsAfterASwitch", bench.cast.afterEnds == [tv])
    }

    do {
      let bench = Bench()
      bench.connectCast()
      _ = bench.hub.connect(deviceId: web.id)
      bench.cast.emit("endRefused", tv, error: GoogleCastTargetPort.disconnectRefused)
      check(
        "aKeptSessionRefusesTheDevice",
        bench.target == tv.id && bench.phase == .connected && bench.hub.snapshot.failedTarget?.id == web.id
          && bench.hub.snapshot.error == GoogleCastTargetPort.endRefused
      )
    }

    do {
      let bench = Bench()
      bench.connectCast()
      _ = bench.hub.connect(deviceId: web.id)
      bench.clock.advance(RemoteTargetConstants.sessionEndWaitMs + RemoteTargetConstants.receiverStopWaitMs)
      check(
        "anEndThatNeverComesFailsTheDevice",
        bench.hub.snapshot.error == GoogleCastTargetPort.endNeverCame && bench.hub.snapshot.failedTarget?.id == web.id
      )
    }
  }

  static let all = PlayOnCapabilities(
    seek: true, skip: true, audioTracks: true, subtitleTracks: true, volume: true, mute: true, navigate: true,
    text: true, message: true, repeatMode: true
  )

  final class Screen: PlayerEngineDelegate {
    var pauses: [Bool] = []
    var loadings: [Bool] = []
    var positions: [Double] = []
    var ready = 0

    func engine(_ engine: TransportEngine, didLoad config: VideoLoadConfig) {}
    func engine(_ engine: TransportEngine, didUpdateProgress position: Double, duration: Double, cacheSeconds: Double) {
      positions.append(position)
    }
    func engine(_ engine: TransportEngine, didChangePause isPaused: Bool) { pauses.append(isPaused) }
    func engine(_ engine: TransportEngine, didChangeLoading isLoading: Bool) { loadings.append(isLoading) }
    func engine(_ engine: TransportEngine, didBecomeReadyToSeek ready: Bool) { self.ready += 1 }
    func engine(_ engine: TransportEngine, didBecomeTracksReady ready: Bool) {}
    func engine(_ engine: TransportEngine, didChangePictureInPicture isActive: Bool) {}
    func engine(_ engine: TransportEngine, didFailWithError message: String) {}
    func engine(_ engine: TransportEngine, didDetectHDRMode mode: HDRMode, fps: Double) {}
    func engineDidReachEnd(_ engine: TransportEngine) {}
  }

  static func playback(_ position: Double, _ capabilities: PlayOnCapabilities = all) -> PlayOnPlayback {
    PlayOnPlayback(
      phase: .playing, itemId: "item", positionSec: position, durationSec: 100, audioIndex: 1, subtitleIndex: 2,
      capabilities: capabilities
    )
  }

  static func engineCases() {
    let server = ReceiverServer(serverAddress: "https://example.com", accessToken: "token", userId: "user")
    let request = ReceiverPlayRequest(items: [ReceiverItem(id: "item")], startPositionTicks: 0, mediaSourceId: "source")
    let clock = Clock()
    var sent: [[String: Any]] = []
    let make = { PlayOnEngine(now: { clock.now }, schedule: clock.schedule, send: { sent.append($0.body) }) }

    do {
      let engine = make()
      let screen = Screen()
      engine.delegate = screen
      engine.publish(playback(10))
      engine.publish(playback(11))
      check(
        "itShowsWhatWasPublished",
        screen.pauses == [false] && screen.loadings == [false] && screen.positions == [10, 11] && screen.ready == 1
          && engine.currentItemId == "item"
      )
      engine.seekTo(position: 50, exact: false)
      engine.publish(playback(12))
      check("aSoughtPositionIsKept", engine.getCurrentPosition() == 50 && screen.positions.last == 50)
      engine.publish(playback(52))
      check("aReportNearItEndsTheHold", engine.getCurrentPosition() == 52)
      engine.seekTo(position: 80, exact: false)
      clock.advance(PlayOnEngine.seekHoldMs)
      engine.publish(playback(53))
      check("theHoldEndsInTime", engine.getCurrentPosition() == 53)

      sent = []
      engine.pause()
      engine.skipToNext()
      engine.disableSubtitles()
      engine.setTargetVolume(2)
      check(
        "onePressIsOneAction",
        sent.map { $0["type"] as? String } == ["pause", "next", "subtitle", "volume"] && sent[2]["index"] as? Int == -1
          && sent[3]["level"] as? Double == 1
      )
    }

    do {
      let engine = make()
      engine.publish(playback(10, PlayOnCapabilities()))
      sent = []
      engine.seekTo(position: 50, exact: false)
      engine.skipToNext()
      engine.skipToPrevious()
      engine.setAudioTrack(1)
      engine.setSubtitleTrack(1)
      engine.setTargetVolume(0.5)
      engine.setMute(true)
      check("whatTheDeviceCannotIsNotSent", sent.isEmpty)
    }

    do {
      let engine = make()
      var results: [[String: Any]] = []
      let heard: (CastLoadResult) -> Void = { results.append(RemotePlayback.resultForJs($0)) }
      sent = []
      engine.load(server: server, request: request, sessionId: nil, completion: heard)
      let first = sent.last?["requestId"] as? String ?? ""
      let body = sent.last?["request"] as? [String: Any]
      check(
        "aLoadCarriesTheRequestAndNoServer",
        body?["mediaSourceId"] as? String == "source" && body?["startPositionTicks"] as? Int64 == 0
          && !String(describing: sent).contains("token")
      )
      engine.load(server: server, request: request, sessionId: nil, completion: heard)
      let second = sent.last?["requestId"] as? String ?? ""
      check("aNewerLoadSupersedes", results.last?["outcome"] as? String == "superseded")
      engine.answer(requestId: first, result: .settled(.loaded))
      check("aLateAnswerIsNotHeard", results.count == 1)
      engine.answer(requestId: second, result: PlayOnEngine.loadResult(outcome: "loaded", error: nil))
      check("theAnswerEndsTheLoad", results.last?["outcome"] as? String == "loaded")
      engine.load(server: server, request: request, sessionId: nil, completion: heard)
      clock.advance(PlayOnEngine.loadTimeoutMs)
      check("aLoadWithoutAnswerTimesOut", results.last?["outcome"] as? String == "timedOut")
      engine.load(server: server, request: request, sessionId: "cast-session", completion: heard)
      check("aCastSessionsLoadIsRefused", results.last?["error"] as? String == ReceiverChannelHub.otherSessionCode)
      engine.load(server: server, request: request, sessionId: nil, completion: heard)
      engine.shutdown()
      check("aSessionLeftSupersedesItsLoad", results.last?["outcome"] as? String == "superseded")
    }
  }

  static func holderCases() {
    let engine = { PlayOnEngine(now: { 0 }, schedule: { _, _ in {} }, send: { _ in }) }
    let holder = RemotePlayback()
    holder.usePlayOnFactory(engine)
    holder.targetChanged(connected: true, suspended: false, playOn: true)
    check("nothingIsTakenBeforeTheFirstRecord", holder.snapshot.capabilities == PlayOnCapabilities())
    (holder.engine as? PlayOnEngine)?.publish(playback(5))
    check(
      "aPlayOnSessionNeedsNoServer",
      holder.snapshot.connected && holder.snapshot.itemId == "item" && holder.snapshot.capabilities == all
    )
    check("continueHereIsOfferedOnlyWhenJsSaysSo", !holder.snapshot.goesOnHere)
    var video = playback(6)
    video.goesOnHere = true
    (holder.engine as? PlayOnEngine)?.publish(video)
    check("continueHereFollowsThePublishedFlag", holder.snapshot.goesOnHere)
    let made = holder.engine
    holder.setServer(ReceiverServer(serverAddress: "https://example.com", accessToken: "token", userId: "user"))
    holder.setServer(nil)
    check("theServerLeavesItAlone", holder.engine === made)
    holder.targetChanged(connected: true, suspended: false)
    check("aCastSessionStillNeedsOne", holder.engine == nil && !holder.snapshot.connected)
  }
}
