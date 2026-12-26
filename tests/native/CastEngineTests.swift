import Foundation

// The Cast engine on fake ports, the cases of CastEngineTest.kt under the same names where iOS has
// the call, plus the ones only iOS has: the engine ticks itself, and a paused status reads its
// stream position. The SDK never runs here.

final class FakeMedia: CastMediaPort {
  var status: CastMediaSnapshot?
  var approximatePosition: TimeInterval = 0
  // The SDK's remote media client holds its listeners weakly.
  weak var listener: CastMediaListener?
  private(set) var calls: [String] = []
  private(set) var seeks: [Double] = []
  private(set) var statusRequests = 0
  /// A status the SDK hands over inside the request for one, as a cached one could be.
  var statusOnRequest: CastMediaSnapshot?
  private var seeksInFlight: [(Bool) -> Void] = []

  func play() { calls.append("play") }
  func pause() { calls.append("pause") }

  func seek(to position: TimeInterval, completion: @escaping (Bool) -> Void) {
    seeks.append(position)
    seeksInFlight.append(completion)
  }

  func requestStatus() {
    statusRequests += 1
    if let statusOnRequest { report(statusOnRequest) }
  }

  /// The receiver reporting a status: the SDK updates the media status, then calls back.
  func report(_ status: CastMediaSnapshot, position: TimeInterval? = nil) {
    self.status = status
    if let position { approximatePosition = position }
    listener?.castMediaDidUpdateStatus()
  }

  /// The SDK forgetting the media status altogether, as iOS's does a moment after the receiver stopped.
  func reportNoStatus() {
    status = nil
    listener?.castMediaDidUpdateStatus()
  }

  func finishSeek(_ succeeded: Bool) {
    seeksInFlight.removeFirst()(succeeded)
  }
}

final class FakeSession: CastSessionPort {
  /// A var: Android's CastSession answers null once the SDK has ended it, so a session may forget its id.
  var sessionId: String?
  let isConnected: Bool
  var media: CastMediaPort?
  var volume: Double? = 0.5
  private(set) var muted: Bool?
  private(set) var volumes: [Double] = []

  init(sessionId: String? = "session-1", isConnected: Bool = true, media: CastMediaPort? = FakeMedia()) {
    self.sessionId = sessionId
    self.isConnected = isConnected
    self.media = media
  }

  func setVolume(_ level: Double) { volumes.append(level) }
  func setMute(_ muted: Bool) { self.muted = muted }
}

final class FakeSource: CastSessionSource {
  var current: CastSessionPort?
  weak var listener: CastSessionListener?

  init(_ current: CastSessionPort?) { self.current = current }
}

/// A clock that moves only when told to, running what fell due in order, what that schedules included.
final class ManualClock {
  private struct Task {
    let id: Int
    let at: Double
    let run: () -> Void
  }

  private var now = 0.0
  private var lastId = 0
  private var tasks: [Task] = []
  private(set) var delays: [Double] = []
  private(set) var cancellations = 0

  var pending: Int { tasks.count }

  lazy var deliver: CastEngine.Delivery = { [unowned self] delay, run in
    self.lastId += 1
    let id = self.lastId
    self.delays.append(delay)
    self.tasks.append(Task(id: id, at: self.now + delay, run: run))
    return { [unowned self] in
      if let index = self.tasks.firstIndex(where: { $0.id == id }) {
        self.tasks.remove(at: index)
        self.cancellations += 1
      }
    }
  }

  func advance(_ ms: Double) {
    let target = now + ms
    while let next = tasks.filter({ $0.at <= target }).min(by: { $0.at < $1.at || ($0.at == $1.at && $0.id < $1.id) }) {
      tasks.removeAll { $0.id == next.id }
      now = next.at
      next.run()
    }
    now = target
  }
}

final class RecordingDelegate: PlayerEngineDelegate {
  var positions: [Double] = []
  var pauses: [Bool] = []
  var loadings: [Bool] = []
  var errors: [String] = []
  var readyToSeek = 0
  var ended = 0
  var seekRequests: [Double] = []
  var playingRequests: [Bool] = []

  func engine(_ engine: TransportEngine, didLoad config: VideoLoadConfig) {}
  func engine(_ engine: TransportEngine, didUpdateProgress position: Double, duration: Double, cacheSeconds: Double) {
    positions.append(position)
  }
  func engine(_ engine: TransportEngine, didChangePause isPaused: Bool) { pauses.append(isPaused) }
  func engine(_ engine: TransportEngine, didChangeLoading isLoading: Bool) { loadings.append(isLoading) }
  func engine(_ engine: TransportEngine, didBecomeReadyToSeek ready: Bool) { if ready { readyToSeek += 1 } }
  func engine(_ engine: TransportEngine, didBecomeTracksReady ready: Bool) {}
  func engine(_ engine: TransportEngine, didChangePictureInPicture isActive: Bool) {}
  func engine(_ engine: TransportEngine, didFailWithError message: String) { errors.append(message) }
  func engine(_ engine: TransportEngine, didDetectHDRMode mode: HDRMode, fps: Double) {}
  func engineDidReachEnd(_ engine: TransportEngine) { ended += 1 }
  func engine(_ engine: TransportEngine, requestsSeekTo position: Double) { seekRequests.append(position) }
  func engine(_ engine: TransportEngine, requestsSeekBy offset: Double) {}
  func engine(_ engine: TransportEngine, requestsPlaying playing: Bool) { playingRequests.append(playing) }
}

let server = ReceiverServer(
  serverAddress: "https://jellyfin.example.test", accessToken: "tok-123", userId: "user-1",
  receiverName: "Living Room TV", receiverId: "cast-device-1", maxBitrate: 8_000_000
)

func ours(_ overrides: [String: Any] = [:]) -> [String: Any] {
  var data: [String: Any] = [
    "itemId": "item-1", "playSessionId": "ps-1", "mediaSourceId": "ms-1", "audioStreamIndex": 1,
    "subtitleStreamIndex": 3, "canSeek": true, "canClientSeek": true, "runtimeTicks": 60_000_000_000 as Int64,
    "startPositionTicks": 0, "playMethod": "Transcode", "liveStreamId": NSNull(),
  ]
  overrides.forEach { data[$0.key] = $0.value }
  return data
}

func snapshot(
  playerState: String = "playing", idleReason: String = "none", customData: [String: Any]? = ours(),
  streamPosition: TimeInterval = 0, streamDuration: TimeInterval = -1, hasTextTracks: Bool = true, hasMedia: Bool = true,
  title: String? = nil, imageUrl: String? = nil
) -> CastMediaSnapshot {
  CastMediaSnapshot(
    playerState: playerState, idleReason: idleReason, hasMedia: hasMedia, streamPosition: streamPosition,
    playbackRate: 1, customData: customData, streamDuration: streamDuration, hasTextTracks: hasTextTracks,
    title: title, imageUrl: imageUrl
  )
}

/// A transcoded track the receiver cannot seek in, loaded at 30 s: it reports 12.5 s from there.
let reloadable: [String: Any] = [
  "itemId": "track-1", "playSessionId": "ps-3", "canClientSeek": false,
  "startPositionTicks": 300_000_000 as Int64, "runtimeTicks": 2_400_000_000 as Int64,
]

/// One case's world: the hub with its port, the session and its media, the clock and the host.
final class Bench {
  let hub = ReceiverChannelHub()
  let port = FakeChannelPort()
  let media = FakeMedia()
  lazy var session = FakeSession(media: media)
  lazy var source = FakeSource(session)
  let clock = ManualClock()
  let delegate = RecordingDelegate()
  var logs: [String] = []
  // What a host does: it keeps its engine, which the ports and the hub only hold weakly.
  private(set) var kept: [CastEngine] = []

  func engine() -> CastEngine {
    hub.attach(port)
    let engine = CastEngine(server: server, sessions: source, hub: hub, deliver: clock.deliver, log: { [unowned self] in self.logs.append($0) })
    engine.delegate = delegate
    kept.append(engine)
    try? engine.start()
    return engine
  }

  /// A started engine whose receiver plays our item at `position`.
  func playing(_ position: TimeInterval = 42.5, _ overrides: [String: Any] = [:], hasTextTracks: Bool = true) -> CastEngine {
    let engine = engine()
    media.report(snapshot(customData: ours(overrides), hasTextTracks: hasTextTracks), position: position)
    return engine
  }

  func sentMessages() -> [[String: Any]] {
    port.sent.compactMap { try? JSONSerialization.jsonObject(with: Data($0.text.utf8)) as? [String: Any] }
  }

  /// Each sent message as its command and its options, in sorted JSON.
  func commands() -> [String] {
    sentMessages().map { message in
      let options = (try? JSONSerialization.data(withJSONObject: message["options"] ?? [:], options: [.sortedKeys])).flatMap { String(data: $0, encoding: .utf8) } ?? "?"
      return "\(message["command"] ?? "?") \(options)"
    }
  }
}

func close(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 1e-9 }

let request = ReceiverPlayRequest(items: [ReceiverItem(id: "item-1", name: "A film", type: "Movie")])

func describe(_ result: CastLoadResult) -> String {
  switch result {
  case .settled(let outcome):
    if case .failed(let error, _) = outcome { return "settled failed \(error.rawValue)" }
    return "settled \(outcome.wireName)"
  case .notSent(let error):
    return "notSent \(error)"
  }
}

final class RecordingBinding: CastBindingListener {
  var lost: [String] = []
  func castEngineDidLoseBinding(sessionId: String?, error: String?) {
    lost.append("\(sessionId ?? "nil") \(error ?? "nil")")
  }
}

extension CastEngine {
  /// Loads the common request and keeps what it settles as.
  func loadRecorded() -> () -> [String] {
    var results: [String] = []
    load(server: server, request: request) { results.append(describe($0)) }
    return { results }
  }
}

func json(_ object: [String: Any]) -> String {
  (try? JSONSerialization.data(withJSONObject: object)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
}

func playRequest(_ raw: [String: Any]) -> ReceiverPlayRequest {
  let items = (raw["items"] as? [[String: Any]] ?? []).map { item in
    ReceiverItem(
      id: item["Id"] as? String, name: item["Name"] as? String, type: item["Type"] as? String,
      isFolder: item["IsFolder"] as? Bool ?? false, channelId: item["ChannelId"] as? String,
      channelName: item["ChannelName"] as? String
    )
  }
  return ReceiverPlayRequest(items: items, startIndex: raw["startIndex"] as? Int)
}

func subtitle(_ engine: CastEngine) -> Int {
  var value = -2
  engine.getCurrentSubtitleTrack { value = $0 }
  return value
}

func audio(_ engine: CastEngine) -> Int {
  var value = -2
  engine.getCurrentAudioTrack { value = $0 }
  return value
}

func commandsSent(on port: FakeChannelPort) -> [String] {
  port.sent.compactMap { ((try? JSONSerialization.jsonObject(with: Data($0.text.utf8))) as? [String: Any])?["command"] as? String }
}

/// The ids of the items a sent message carries.
func itemIds(_ message: [String: Any]?) -> [String] {
  ((message?["options"] as? [String: Any])?["items"] as? [[String: Any]] ?? []).compactMap { $0["Id"] as? String }
}

/// What the receiver queues: the last PlayNow it took, then each PlayLast after it; `refused` holds the
/// indexes in `port.sent` of the sends the channel refused.
func receiverQueue(_ bench: Bench, refused: Set<Int> = []) -> [String] {
  let messages = bench.sentMessages().enumerated().filter { !refused.contains($0.offset) }.map(\.element)
  guard let last = messages.lastIndex(where: { $0["command"] as? String == "PlayNow" }) else { return [] }
  return messages[last...].flatMap { itemIds($0) }
}

/// A playlist of a thousand tracks and more: more than ten windows.
let longQueue = 10 * CastEngineConstants.maxQueueItems + 1

/// "t-1" playing, cast with `enqueued` after it.
func playingOne(_ bench: Bench, _ enqueued: [String] = []) -> CastEngine {
  let engine = bench.engine()
  engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "t-1")])) { _ in }
  if !enqueued.isEmpty { engine.enqueue(itemIds: enqueued) }
  bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-2"])), position: 0)
  return engine
}

/// A load the channel refuses, sent while the results are held, then every result handed over: the index
/// of its PlayNow in `port.sent`.
func refuseALoad(_ bench: Bench, _ engine: CastEngine) -> Set<Int> {
  let refused: Set<Int> = [bench.port.sent.count]
  bench.port.sendError = "down"
  engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
  bench.port.sendError = nil
  bench.port.holdResults = false
  bench.port.releaseResults()
  return refused
}

@main
enum CastEngineTests {
  static var failures: [String] = []
  static var cases = 0
  static let ns = ReceiverProtocol.namespace

  static func check(_ name: String, _ ok: Bool) {
    cases += 1
    if !ok { failures.append(name) }
  }

  static func main() {
    let vectors = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "e2e/fixtures/receiver-protocol"

    // Binding and state

    do {
      let bench = Bench()
      _ = bench.engine()
      check(
        "startBindsTheConnectedSessionAndStarts",
        bench.media.listener != nil && bench.media.statusRequests == 1 && bench.hub.isReady(namespace: ns)
      )
    }

    do {
      let bench = Bench()
      bench.source.current = FakeSession(isConnected: false)
      bench.hub.attach(bench.port)
      let engine = CastEngine(server: server, sessions: bench.source, hub: bench.hub, deliver: bench.clock.deliver)
      var thrown = false
      do { try engine.start() } catch CastEngineError.noSession { thrown = true } catch {}
      check("startWithoutAConnectedSessionThrows", thrown && bench.media.listener == nil)
    }

    // A second bind would subscribe and ask for a status again.
    do {
      let bench = Bench()
      let engine = bench.engine()
      try? engine.start()
      check(
        "aSecondStartBindsNothingMore",
        bench.media.statusRequests == 1 && bench.logs.filter { $0.hasPrefix("bound to session") }.count == 1
      )
    }

    do {
      let bench = Bench()
      _ = bench.engine()
      ["playing", "playing", "paused", "buffering"].forEach { bench.media.report(snapshot(playerState: $0)) }
      check(
        "playingPausedAndBufferingReachTheDelegateOnce",
        bench.delegate.pauses == [false, true] && bench.delegate.loadings == [false, true]
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "idle", idleReason: "error"))
      check(
        "anIdleErrorReportsThePlaybackError",
        bench.delegate.errors == ["The receiver stopped on a playback error"] && engine.phase == .stopped
          && !engine.stopRequested
      )
    }

    // iOS's SDK drops the media from the status the receiver stops on (an empty file it could not play): the
    // error is said all the same.
    do {
      let bench = Bench()
      _ = bench.playing()
      bench.media.report(snapshot(playerState: "idle", idleReason: "error", customData: nil, hasMedia: false))
      check(
        "anErrorStopWithoutMediaReportsThePlaybackError",
        bench.delegate.errors == ["The receiver stopped on a playback error"]
      )
    }

    // Nothing plays once the receiver stops: a stall it stopped on ends the loading.
    do {
      let bench = Bench()
      _ = bench.playing()
      bench.media.report(snapshot(playerState: "buffering"))
      bench.media.report(snapshot(playerState: "idle", idleReason: "error"))
      check("aStallTheReceiverStopsOnEndsTheLoading", bench.delegate.loadings == [false, true, false])
    }

    do {
      let bench = Bench()
      _ = bench.engine()
      bench.media.report(snapshot())
      bench.media.report(snapshot())
      let once = bench.delegate.readyToSeek == 1
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2"])))
      check("canSeekMakesTheEngineReadyToSeekOncePerPlaySession", once && bench.delegate.readyToSeek == 2)
    }

    // Position and duration

    do {
      let bench = Bench()
      _ = bench.engine()
      bench.clock.advance(5_000)
      check("noPositionBeforeAStatusWithMedia", bench.delegate.positions.isEmpty)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      let runtime = engine.getDuration() == 6000
      bench.media.report(snapshot(customData: ours(["runtimeTicks": NSNull()]), streamDuration: 120))
      let stream = engine.getDuration() == 120
      bench.media.report(snapshot(customData: ours(["runtimeTicks": NSNull()]), streamDuration: .infinity))
      check("durationIsTheRuntimeThenTheStreamThenZero", runtime && stream && engine.getDuration() == 0)
    }

    do {
      let url = URL(fileURLWithPath: vectors).appendingPathComponent("media-position.json")
      let file = (try? JSONSerialization.jsonObject(with: Data(contentsOf: url))) as? [String: Any]
      let positionCases = (file?["cases"] as? [[String: Any]]) ?? []
      var all = !positionCases.isEmpty
      for positionCase in positionCases {
        guard let input = positionCase["input"] as? [String: Any], let expected = positionCase["expected"] as? Double else {
          all = false
          continue
        }
        let bench = Bench()
        let engine = bench.engine()
        bench.media.report(snapshot(customData: input["customData"] as? [String: Any]), position: (input["currentTime"] as? Double) ?? 0)
        if !close(engine.getCurrentPosition(), expected) {
          all = false
          print("media-position.json: \(positionCase["name"] ?? "?") gave \(engine.getCurrentPosition())")
        }
      }
      check("mediaPositionThroughTheEngine", all)
    }

    // Transport

    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.play()
      engine.pause()
      check("transportUsesTheMediaChannel", bench.media.calls == ["play", "pause"] && bench.port.sent.isEmpty)
    }

    do {
      let bench = Bench()
      bench.session.media = nil
      let engine = bench.engine()
      engine.play()
      engine.pause()
      check("transportWithoutAMediaSessionDoesNothing", bench.media.calls.isEmpty)
    }

    // Seeks

    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.seekTo(position: 125.6)
      check("aSeekTheReceiverCanDoGoesThroughTheMediaChannel", bench.media.seeks == [125.6] && bench.port.sent.isEmpty)
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["canSeek": false])
      engine.seekTo(position: 10)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled"))
      engine.seekTo(position: 10)
      check("aSeekIsIgnoredOnLiveOrIdle", bench.media.seeks.isEmpty && bench.port.sent.isEmpty)
    }

    // Vigilance 3: a Seek the receiver reloads for must not jump to the old start plus the new time.
    do {
      let bench = Bench()
      let engine = bench.playing(12.5, reloadable)
      let before = close(engine.getCurrentPosition(), 42.5)
      engine.seekTo(position: 125.6)
      let sent = bench.commands().last == #"Seek {"position":126}"#
      let held = close(engine.getCurrentPosition(), 125.6)
      bench.media.approximatePosition = 13
      bench.clock.advance(1_000)
      let stillHeld = close(engine.getCurrentPosition(), 125.6)
      var next = reloadable
      next["playSessionId"] = "ps-4"
      next["startPositionTicks"] = 1_260_000_000 as Int64
      bench.media.report(snapshot(customData: ours(next)), position: 0.5)
      check(
        "aSeekTheReceiverCannotDoHoldsTheTargetUntilTheNewPlaySession",
        before && sent && held && stillHeld && close(engine.getCurrentPosition(), 126.5) && bench.delegate.loadings.last == false
      )
    }

    // A stream change for the same item: the status that interrupts the old stream still carries its
    // customData, while the time is the new stream's. The position holds until the new play session.
    do {
      let bench = Bench()
      let engine = bench.playing(12.5, reloadable)
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted", customData: ours(reloadable), streamPosition: 0))
      let held = close(engine.getCurrentPosition(), 42.5)
      bench.clock.advance(1_000)
      check("anInterruptedStatusHoldsThePosition", held && close(engine.getCurrentPosition(), 42.5))
    }

    // iOS has no tracked seek: a seek shows up as the position of the next status, the target's.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.seekTo(position: 125.6)
      bench.media.finishSeek(true)
      bench.media.report(snapshot(), position: 125.6)
      let standard = bench.delegate.positions.last.map { close($0, 125.6) } ?? false
      bench.media.report(snapshot(customData: ours(reloadable)), position: 12.5)
      engine.seekTo(position: 126.5)
      var next = reloadable
      next["playSessionId"] = "ps-4"
      next["startPositionTicks"] = 1_260_000_000 as Int64
      bench.media.report(snapshot(customData: ours(next)), position: 0.5)
      let reloaded = bench.delegate.positions.last.map { close($0, 126.5) } ?? false
      check("aSeekIsReportedAtTheStatusThatHasIt", standard && reloaded)
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.seekBy(offset: 30)
      check("seekByAddsToThePositionInTheItem", bench.media.seeks.count == 1 && close(bench.media.seeks[0], 72.5))
    }

    do {
      let bench = Bench()
      let engine = bench.playing(12.5, reloadable)
      engine.seekTo(position: 125.6)
      bench.clock.advance(29_999)
      let notYet = bench.delegate.errors.isEmpty
      bench.clock.advance(1)
      // Back to what the receiver reports: 12.5 s into a stream loaded at 30 s.
      check(
        "aReloadThatNeverSettlesGivesUpAfterThirtySeconds",
        notYet && bench.delegate.errors == ["timed_out"] && close(engine.getCurrentPosition(), 42.5)
      )
    }

    // Tracks and calls that do nothing

    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.setSubtitleTrack(3)
      engine.disableSubtitles()
      check(
        "aSubtitleChangeSendsTheJellyfinIndex",
        bench.commands() == [#"SetSubtitleStreamIndex {"index":3}"#, #"SetSubtitleStreamIndex {"index":-1}"#]
      )
    }

    // No text track loaded: the receiver would name the index in its reports and show nothing.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, hasTextTracks: false)
      engine.setSubtitleTrack(3)
      let request = ReceiverPlayRequest(
        items: [ReceiverItem(id: "item-1")], startPositionTicks: 425_000_000, mediaSourceId: "ms-1",
        audioStreamIndex: 1, subtitleStreamIndex: 3
      )
      let expected = (try? ReceiverProtocol.playNow(server: server, request: request)) ?? [:]
      let sent = bench.sentMessages()
      check(
        "aSubtitleChangeWithoutTextTracksReloadsThroughPlayNow",
        sent.count == 1 && NSDictionary(dictionary: sent[0]).isEqual(to: expected)
      )
    }

    // Sent while the receiver loads, a subtitle is named in its reports and no track turns on (bench, 18/11,
    // 3 times out of 4). Sent at the buffering that follows, it is turned off again: the receiver sets the track
    // its load named once that load completes, after buffering (bench, 18/11, 3 times out of 3). The pick shows
    // at once and goes once the receiver plays.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      engine.setSubtitleTrack(0)
      let heldBack = bench.commands().isEmpty && subtitle(engine) == 0
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      let heldWhileBuffering = bench.commands().isEmpty && subtitle(engine) == 0
      bench.media.report(snapshot(customData: ours(["subtitleStreamIndex": 0])), position: 0.5)
      check(
        "aSubtitlePickedWhileTheReceiverLoadsGoesOnceItPlays",
        heldBack && heldWhileBuffering && bench.commands() == [#"SetSubtitleStreamIndex {"index":0}"#]
          && subtitle(engine) == 0
      )
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      engine.setSubtitleTrack(0)
      engine.setSubtitleTrack(2)
      bench.media.report(snapshot(customData: ours(["subtitleStreamIndex": -1])), position: 0)
      check(
        "theLastSubtitlePickedWhileTheReceiverLoadsIsTheOneSent",
        bench.commands() == [#"SetSubtitleStreamIndex {"index":2}"#]
      )
    }

    // Whether the receiver has text tracks is known once it has loaded: decided then, not while it loads.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      engine.setSubtitleTrack(3)
      bench.media.report(
        snapshot(playerState: "buffering", customData: ours(["subtitleStreamIndex": -1]), hasTextTracks: false), position: 0
      )
      let heldWhileBuffering = bench.port.sent.isEmpty
      bench.media.report(snapshot(customData: ours(["subtitleStreamIndex": -1]), hasTextTracks: false), position: 0)
      let sent = bench.sentMessages()
      let options = sent.first?["options"] as? [String: Any]
      check(
        "aSubtitlePickedWhileLoadingReloadsWhenTheLoadedItemHasNoTextTrack",
        heldWhileBuffering && sent.map { $0["command"] as? String ?? "?" } == ["PlayNow"]
          && options?["subtitleStreamIndex"] as? Int == 3
      )
    }

    // Another play session plays what its own load named, and a stopped item takes no command.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      engine.setSubtitleTrack(0)
      bench.media.report(
        snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2", "subtitleStreamIndex": -1])), position: 0
      )
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "subtitleStreamIndex": -1])), position: 0)
      engine.setSubtitleTrack(5)
      bench.media.report(
        snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-3", "subtitleStreamIndex": -1])), position: 0
      )
      engine.setSubtitleTrack(2)
      bench.media.report(
        snapshot(playerState: "idle", idleReason: "cancelled", customData: ours(["playSessionId": "ps-3"])), position: 0
      )
      check(
        "aSubtitlePickedWhileLoadingIsDroppedByAnotherPlaySessionOrAStop",
        bench.commands() == [#"SetSubtitleStreamIndex {"index":5}"#]
      )
    }

    // Without autoplay the receiver goes from buffering to paused: that is where its load has completed too.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      engine.setSubtitleTrack(0)
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      let heldWhileBuffering = bench.commands().isEmpty
      bench.media.report(snapshot(playerState: "paused", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      check(
        "aSubtitlePickedWhileTheReceiverLoadsGoesOnceItIsPaused",
        heldWhileBuffering && bench.commands() == [#"SetSubtitleStreamIndex {"index":0}"#]
      )
    }

    // Buffering after the receiver has played is a stall, not the load: nothing resets the track there.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1])
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["subtitleStreamIndex": -1])), position: 42.5)
      engine.setSubtitleTrack(0)
      check(
        "aSubtitlePickedWhileTheReceiverBuffersAfterPlayingGoesAtOnce",
        bench.commands() == [#"SetSubtitleStreamIndex {"index":0}"#]
      )
    }

    // The receiver reports the subtitle its load named while it loads: a quality reload sent then carried that
    // one and the pick waiting was lost (bench, 18/11). The reload carries the pick, and nothing else sends it.
    do {
      let bench = Bench()
      let engine = bench.engine()
      var capped = server
      capped.maxBitrate = 4_000_000
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-1")])) { _ in }
      engine.reloadCurrentItem(server: capped)
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      engine.setSubtitleTrack(0)
      bench.port.deliver(
        #"{"type":"playbackstart","data":{"PlayState":{"SubtitleStreamIndex":null,"AudioStreamIndex":1,"PlaySessionId":"ps-1"}}}"#
      )
      let stillMarked = subtitle(engine) == 0
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      bench.media.report(snapshot(customData: ours(["subtitleStreamIndex": -1])), position: 0)
      let commands = bench.sentMessages().map { $0["command"] as? String ?? "?" }
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      bench.media.report(snapshot(customData: ours(["subtitleStreamIndex": -1])), position: 0)
      check(
        "aReloadSentWhileASubtitlePickWaitsCarriesThePick",
        stillMarked && commands == ["PlayNow", "PlayNow"] && options?["subtitleStreamIndex"] as? Int == 0
          && bench.sentMessages().count == 2
      )
    }

    // A report the TV sent before it took a subtitle asked for here still names the old one. Taken as the TV's answer,
    // the off it named read as the user's, and the subtitles on mute stayed off (review of #2648).
    func reportsSubtitle(_ bench: Bench, _ index: Int) {
      bench.port.deliver("{\"type\":\"playbackprogress\",\"data\":{\"PlayState\":{\"SubtitleStreamIndex\":\(index)}}}")
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1])
      var heard: [Int] = []
      engine.onStateChanged = { heard.append(subtitle(engine)) }
      engine.setSubtitleTrack(9)
      reportsSubtitle(bench, -1)
      let kept = subtitle(engine) == 9
      reportsSubtitle(bench, 9)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs)
      check(
        "anOldReportOfTheTvDoesNotUndoTheSubtitleAskedFor",
        kept && subtitle(engine) == 9 && !heard.isEmpty && heard.allSatisfy { $0 == 9 }
      )
    }

    // Once the TV named it, what it reports next is a choice made on the TV.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1])
      engine.setSubtitleTrack(9)
      reportsSubtitle(bench, 9)
      reportsSubtitle(bench, -1)
      check("aSubtitleTurnedOffOnTheTvAfterItsReportIsFollowedAtOnce", subtitle(engine) == -1)
    }

    // Turned off on the TV before it ever reported the one asked for: nothing tells that off from an old one, so the
    // phone follows once the wait ends.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": 3])
      engine.setSubtitleTrack(9)
      reportsSubtitle(bench, 3)
      reportsSubtitle(bench, -1)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs - 1)
      let waited = subtitle(engine) == 9
      var changes = 0
      engine.onStateChanged = { changes += 1 }
      bench.clock.advance(1)
      check(
        "aSubtitleTurnedOffOnTheTvDuringTheWaitIsFollowedAtItsEnd",
        waited && subtitle(engine) == -1 && changes == 1
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1])
      engine.setSubtitleTrack(9)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs)
      check("aSubtitleAskedForStaysWhenTheTvReportsNothing", subtitle(engine) == 9)
    }

    // The second pick is the one waited for: a report of the first is old too.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1])
      engine.setSubtitleTrack(9)
      engine.setSubtitleTrack(3)
      reportsSubtitle(bench, 9)
      let second = subtitle(engine) == 3
      engine.disableSubtitles()
      reportsSubtitle(bench, 3)
      check("aReportOfAnEarlierPickDoesNotUndoTheLastOne", second && subtitle(engine) == -1)
    }

    // A mute makes the TV report its volume, still naming the subtitle from before the one the mute asked for. A TV that
    // plays names the new one within 1.5 s; paused or stalled it reports nothing more, and the wait ended on the old
    // report: the subtitles on mute gave up and stayed on (bench, 23/12, 2 times out of 2).
    func tvIs(_ bench: Bench, _ state: String) {
      bench.media.report(snapshot(playerState: state, customData: ours(["subtitleStreamIndex": -1])))
    }
    func askedWhile(_ bench: Bench, _ state: String) -> CastEngine {
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1])
      tvIs(bench, state)
      engine.setSubtitleTrack(9)
      reportsSubtitle(bench, -1)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs * 2)
      return engine
    }

    for (state, name) in [
      ("paused", "anOldReportOfAPausedTvDoesNotUndoTheSubtitleAskedFor"),
      ("buffering", "anOldReportOfAStalledTvDoesNotUndoTheSubtitleAskedFor"),
    ] {
      let bench = Bench()
      let engine = askedWhile(bench, state)
      let kept = subtitle(engine) == 9
      tvIs(bench, "playing")
      reportsSubtitle(bench, 9)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs)
      check(name, kept && subtitle(engine) == 9)
    }

    do {
      let bench = Bench()
      let engine = askedWhile(bench, "paused")
      tvIs(bench, "playing")
      reportsSubtitle(bench, -1)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs - 1)
      let waited = subtitle(engine) == 9
      bench.clock.advance(1)
      check("aSubtitleThePausedTvDidNotTakeIsFollowedOnceItPlayedForTheWait", waited && subtitle(engine) == -1)
    }

    // Another phone picked 3 during the pause, and the TV played a moment between two pauses.
    do {
      let bench = Bench()
      let engine = askedWhile(bench, "paused")
      tvIs(bench, "playing")
      reportsSubtitle(bench, 3)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs - 1)
      tvIs(bench, "paused")
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs)
      let kept = subtitle(engine) == 9
      tvIs(bench, "playing")
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs)
      check("aShortPlayBetweenTwoPausesDoesNotEndTheWait", kept && subtitle(engine) == 3)
    }

    // The sound back in the same pause, or None picked by hand.
    do {
      let bench = Bench()
      let engine = askedWhile(bench, "paused")
      engine.disableSubtitles()
      reportsSubtitle(bench, 9)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs * 2)
      let off = subtitle(engine) == -1
      tvIs(bench, "playing")
      reportsSubtitle(bench, -1)
      check("subtitlesTurnedOffAgainInTheSamePauseStayOff", off && subtitle(engine) == -1)
    }

    do {
      let bench = Bench()
      let engine = askedWhile(bench, "paused")
      bench.media.report(snapshot(customData: ours(["itemId": "item-2", "playSessionId": "ps-2", "subtitleStreamIndex": 3])))
      let next = subtitle(engine) == 3
      reportsSubtitle(bench, -1)
      check("theWaitOfAPausedTvEndsWithItsPlaySession", next && subtitle(engine) == -1)
    }

    do {
      let bench = Bench()
      let engine = askedWhile(bench, "paused")
      bench.source.listener?.castSessionDidEnd(sessionId: "session-1", error: nil)
      try? engine.start()
      tvIs(bench, "playing")
      reportsSubtitle(bench, 3)
      check("theWaitOfAPausedTvEndsWithItsSession", subtitle(engine) == 3)
    }

    // Stopped, the TV reports nothing more either: the item kept to play again keeps the subtitle asked for. Android's
    // stop keeps the media, and reads as any status.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1])
      engine.setSubtitleTrack(9)
      reportsSubtitle(bench, -1)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled", customData: nil, hasMedia: false), position: 0)
      bench.clock.advance(CastEngineConstants.subtitleReportWaitMs)
      check("anOldReportOfATvStoppedSinceDoesNotUndoTheSubtitleAskedFor", engine.currentItemId == "item-1" && subtitle(engine) == 9)
    }

    // A subtitle the receiver has not loaded goes by a reload: the stream it replaces still reports the old one.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1], hasTextTracks: false)
      engine.setSubtitleTrack(9)
      reportsSubtitle(bench, -1)
      let kept = subtitle(engine) == 9
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "subtitleStreamIndex": 9])))
      reportsSubtitle(bench, -1)
      check("anOldReportDuringAReloadDoesNotUndoTheSubtitleAskedFor", kept && subtitle(engine) == -1)
    }

    // The wait belongs to the play session: the next item's reports are followed at once.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["subtitleStreamIndex": -1])
      engine.setSubtitleTrack(9)
      bench.media.report(snapshot(customData: ours(["itemId": "item-2", "playSessionId": "ps-2", "subtitleStreamIndex": 3])))
      reportsSubtitle(bench, -1)
      check("theWaitForAReportEndsWithItsPlaySession", subtitle(engine) == -1)
    }

    // An audio change reloads under a new play session, which plays what its own load named: a subtitle picked while
    // the receiver started went with the old session. The item now plays again with both.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      engine.setSubtitleTrack(3)
      engine.setAudioTrack(2)
      let commands = bench.sentMessages().map { $0["command"] as? String ?? "?" }
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      let marked = audio(engine) == 2 && subtitle(engine) == 3
      bench.media.report(
        snapshot(customData: ours(["playSessionId": "ps-2", "audioStreamIndex": 2, "subtitleStreamIndex": 3])), position: 0
      )
      check(
        "anAudioChangeWhileASubtitlePickWaitsCarriesThePick",
        commands == ["PlayNow"] && options?["audioStreamIndex"] as? Int == 2
          && options?["subtitleStreamIndex"] as? Int == 3 && marked && bench.sentMessages().count == 1
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.setAudioTrack(2)
      let sent = bench.commands() == [#"SetAudioStreamIndex {"index":2}"#]
      let loading = bench.delegate.loadings.last == true
      bench.media.report(snapshot())
      let stillLoading = bench.delegate.loadings.last == true
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "audioStreamIndex": 2])))
      check(
        "anAudioChangeSendsSetAudioStreamIndexAndWaitsForTheReload",
        sent && loading && stillLoading && bench.delegate.loadings.last == false
      )
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(customData: nil))
      engine.setSubtitleTrack(3)
      engine.disableSubtitles()
      engine.setAudioTrack(2)
      check("trackCommandsWithoutOurMediaSendNothing", bench.port.sent.isEmpty)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      let fromCustomData = subtitle(engine) == 3 && audio(engine) == 1
      bench.port.deliver(#"{"type":"playbackprogress","data":{"PlayState":{"SubtitleStreamIndex":5,"AudioStreamIndex":2,"PlaySessionId":"ps-1"}}}"#)
      let fromBus = subtitle(engine) == 5 && audio(engine) == 2
      // Dropped for another load: a drop with no reason is a stop, which keeps the item and its tracks.
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted", customData: nil, hasMedia: false))
      var lists: [[[String: Any]]] = []
      engine.getSubtitleTracks { lists.append($0) }
      engine.getAudioTracks { lists.append($0) }
      check(
        "trackGettersReadTheBusThenTheCustomData",
        fromCustomData && fromBus && subtitle(engine) == -1 && audio(engine) == -1 && lists.count == 2 && lists.allSatisfy { $0.isEmpty }
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.setSpeed(speed: 2)
      engine.setAudioDelay(1)
      engine.setVolumeBoost(150)
      engine.setDialogueBoost(true)
      engine.setMonoDownmix(true)
      engine.addSubtitleFile(url: "https://jellyfin.example.test/sub.vtt", select: true)
      check(
        "speedStaysAtOneAndLocalOnlyCallsDoNothing",
        engine.getSpeed() == 1 && bench.port.sent.isEmpty && bench.media.calls.isEmpty
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.loadVideo(config: VideoLoadConfig(url: URL(string: "https://jellyfin.example.test/stream")!), force: false)
      check("aUrlLoadIsRefused", bench.delegate.errors == ["The Cast engine plays Jellyfin items, not URLs"])
    }

    // A track change the channel could not send: the getters keep the track the receiver plays, and
    // the host hears why.
    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.port.sendError = "receiver busy"
      engine.setSubtitleTrack(5)
      engine.setAudioTrack(2)
      check(
        "aTrackChangeTheChannelCannotSendIsUndoneAndReported",
        subtitle(engine) == 3 && audio(engine) == 1 && bench.delegate.errors == ["receiver busy", "receiver busy"]
      )
    }

    // A send of the item the TV holds stopped, refused: the stop the TV still shows is the one from before the
    // send, not one of the send's. The next load takes that back.
    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled"), position: 0)
      let before = !engine.afterFailedLoad
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-1")])) { _ in }
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      let refused = engine.phase == .stopped && engine.afterFailedLoad
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-1")])) { _ in }
      check("aRefusedSendLeavesWhatTheTvShowsToBeforeIt", before && refused && !engine.afterFailedLoad)
    }

    // The receiver could not reload for the new audio track, or never said so: the getters go back to
    // the track it plays.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.setAudioTrack(2)
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      let afterFailure = audio(engine) == 1
      engine.setAudioTrack(2)
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      check("anAudioChangeTheReceiverDoesNotLoadIsUndone", afterFailure && audio(engine) == 1)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.setAudioTrack(2)
      bench.media.report(snapshot(playerState: "idle", customData: nil, hasMedia: false))
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      check("aReloadThatSettlesWithoutMediaEndsTheLoading", bench.delegate.loadings.last == false)
    }

    // Volume, identity and detaching

    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.setMute(true)
      engine.setTargetVolume(0.3)
      let sent = bench.session.muted == true && bench.session.volumes == [0.3]
      bench.source.listener?.castSessionDidReceiveVolume(0.25, muted: false)
      check("muteAndTargetVolumeUseTheSession", sent && engine.targetVolume == 0.25)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      let ours = engine.currentItemId == "item-1"
      bench.media.report(snapshot(customData: nil))
      check("currentItemIdIsOurCustomDataItem", ours && engine.currentItemId == nil)
    }

    // Shutting the engine down never stops the TV.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.shutdown()
      check(
        "stopDetachesAndSendsNothing",
        bench.media.listener == nil && bench.port.unregistrations == [ns] && bench.port.sent.isEmpty && !bench.media.calls.contains("stop")
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing(12.5, reloadable)
      engine.seekTo(position: 125.6)
      engine.setSubtitleTrack(3)
      engine.setAudioTrack(2)
      check(
        "noSentMessageIsLogged",
        !bench.port.sent.isEmpty && !bench.logs.isEmpty && !bench.logs.contains { $0.contains("tok-123") }
      )
    }

    // What only iOS has

    // destroy() forgets the item, as the mpv engine rebuilds its handle there, and keeps the binding.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.destroy()
      let forgotten = engine.currentItemId == nil && engine.getCurrentPosition() == 0 && engine.getDuration() == 0
      let bound = bench.media.listener != nil && bench.port.unregistrations.isEmpty
      bench.media.report(snapshot(), position: 10)
      check("destroyForgetsTheItemAndKeepsTheBinding", forgotten && bound && engine.currentItemId == "item-1")
    }

    // No progress listener on iOS: the engine asks for a delivery every second while media plays.
    do {
      let bench = Bench()
      let engine = bench.playing()
      let afterStatus = bench.delegate.positions.count
      bench.clock.advance(3_000)
      let ticks = bench.delegate.positions.count - afterStatus
      let everySecond = bench.clock.delays.allSatisfy { $0 == 1_000 } && bench.clock.delays.count == 4
      engine.shutdown()
      check(
        "theEngineTicksEverySecondWhileMediaPlays",
        ticks == 3 && everySecond && bench.clock.cancellations == 1 && bench.clock.pending == 0
      )
    }

    // The SDK extrapolates the approximate position while playing only: paused, the status has it.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.approximatePosition = 50
      bench.media.report(snapshot(playerState: "paused", streamPosition: 42))
      check("aPausedStatusReportsItsStreamPosition", engine.getCurrentPosition() == 42)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "paused"))
      engine.play()
      let afterPlay = engine.intendedPlayState
      bench.media.report(snapshot(playerState: "paused"))
      check("intendedPlayStateFollowsTheCommandsAndTheStatus", afterPlay && !engine.intendedPlayState)
    }

    // The host keeps its own position bookkeeping: the system's requests go to it, untouched.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.requestSeek(to: 12)
      engine.requestPlaying(false)
      check(
        "requestsGoThroughTheHost",
        bench.delegate.seekRequests == [12] && bench.delegate.playingRequests == [false] && bench.media.seeks.isEmpty && bench.media.calls.isEmpty
      )
    }

    // Loading

    do {
      let bench = Bench()
      _ = bench.engine().loadRecorded()
      let expected = (try? ReceiverProtocol.playNow(server: server, request: request)) ?? [:]
      let sent = bench.sentMessages()
      check(
        "aLoadSendsOnePlayNowBuiltByTheProtocol",
        sent.count == 1 && NSDictionary(dictionary: sent[0]).isEqual(to: expected) && bench.delegate.loadings == [true]
          && !bench.logs.contains { $0.contains("tok-123") }
      )
    }

    // Each case of load-outcomes.json through the engine's own deadline, port and media channel.
    do {
      let url = URL(fileURLWithPath: vectors).appendingPathComponent("load-outcomes.json")
      let file = (try? JSONSerialization.jsonObject(with: Data(contentsOf: url))) as? [String: Any] ?? [:]
      let outcomeCases = file["cases"] as? [[String: Any]] ?? []
      var all = !outcomeCases.isEmpty
      for outcomeCase in outcomeCases {
        let name = outcomeCase["name"] as? String ?? "?"
        let sent = playRequest(outcomeCase["request"] as? [String: Any] ?? file["request"] as? [String: Any] ?? [:])
        let bench = Bench()
        let engine = bench.engine()
        if let previous = outcomeCase["previous"] as? [String: Any] { bench.media.report(snapshot(customData: previous)) }
        var results: [CastLoadResult] = []
        engine.load(server: server, request: sent) { results.append($0) }
        let expected = outcomeCase["expected"] as? [String: Any] ?? [:]
        if expected["refused"] as? String == "container" {
          let refused: Bool
          if case .notSent = results.first { refused = results.count == 1 } else { refused = false }
          if !refused || !bench.port.sent.isEmpty {
            all = false
            print("load-outcomes.json: \(name) was not refused")
          }
          continue
        }
        for event in outcomeCase["events"] as? [[String: Any]] ?? [] {
          if let status = event["status"] as? [String: Any] {
            bench.media.report(snapshot(playerState: status["playerState"] as? String ?? "unknown", customData: status))
          } else if let message = event["message"] as? [String: Any] {
            bench.port.deliver(json(message))
          } else if event["timeout"] as? Bool == true {
            bench.clock.advance(CastEngineConstants.loadTimeoutMs)
          } else if event["supersede"] as? Bool == true {
            engine.load(server: server, request: sent) { _ in }
          }
        }
        var want = "settled \(expected["status"] as? String ?? "?")"
        if let error = expected["error"] as? String { want = "settled failed \(error)" }
        // Exactly once: a second completion after the expected one is a failure too.
        let got = results.map(describe)
        if got != [want] {
          all = false
          print("load-outcomes.json: \(name) gave \(got), expected \(want)")
        }
      }
      check("loadOutcomesShareTheEngineDeadline", file["timeoutMs"] as? Double == CastEngineConstants.loadTimeoutMs)
      check("loadOutcomesThroughTheEngine", all)
    }

    do {
      let bench = Bench()
      bench.source.current = nil
      let results = bench.engine().loadRecorded()
      check("aLoadWithoutSessionIsNotSent", results() == ["notSent No connected Cast session"] && bench.port.sent.isEmpty)
    }

    // Review 34: a session that replaced the one JS checked got its play. The load names the session it is meant
    // for, and the engine sends nothing once it is bound to another one.
    do {
      let bench = Bench()
      var results: [String] = []
      bench.engine().load(server: server, request: request, sessionId: "session-2") { results.append(describe($0)) }
      check(
        "aLoadMeantForAnotherSessionIsNotSent",
        results == ["notSent \(ReceiverChannelHub.otherSessionError)"] && bench.port.sent.isEmpty
          && bench.clock.pending == 0
      )
    }

    do {
      let bench = Bench()
      bench.engine().load(server: server, request: request, sessionId: "session-1") { _ in }
      check("aLoadMeantForItsOwnSessionIsSent", bench.port.sent.count == 1)
    }

    do {
      let bench = Bench()
      bench.port.sendError = "receiver busy"
      let results = bench.engine().loadRecorded()
      check("aLoadTheChannelCannotSendIsNotSentAndLeavesNoTimer", results() == ["notSent receiver busy"] && bench.clock.pending == 0)
    }

    do {
      let bench = Bench()
      let results = bench.engine().loadRecorded()
      let loading = bench.delegate.loadings == [true]
      bench.media.report(snapshot())
      check(
        "aPendingLoadIsLoadingUntilItSettles",
        loading && results() == ["settled loaded"] && bench.delegate.loadings == [true, false]
      )
    }

    // The host acts on Loaded from the status that settled it, which is the engine's by then.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: request) { result in
        if case .settled(.loaded) = result { engine.seekTo(position: 30) }
      }
      bench.media.report(snapshot())
      check("aLoadSettlesOnceItsStatusIsTheEngines", bench.media.seeks == [30])
    }

    // Two presses on Play that cross: the first answers superseded and loading never blinks off between them.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let first = engine.loadRecorded()
      var second: [String] = []
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")])) { second.append(describe($0)) }
      let superseded = first() == ["settled superseded"] && bench.delegate.loadings == [true]
      bench.media.report(snapshot(customData: ours(["itemId": "item-2", "playSessionId": "ps-2"])))
      check(
        "aSecondLoadSupersedesTheFirst",
        superseded && second == ["settled loaded"] && commandsSent(on: bench.port) == ["PlayNow", "PlayNow"]
      )
    }

    // The account's server changed under a live engine: nothing is sent then, the next command carries it.
    do {
      let bench = Bench()
      let engine = bench.playing()
      let sent = bench.port.sent.count
      engine.useServer(
        ReceiverServer(
          serverAddress: server.serverAddress, accessToken: "tok-other", userId: server.userId,
          receiverName: server.receiverName, maxBitrate: 4_000_000
        )
      )
      let quiet = bench.port.sent.count == sent
      engine.skipToNext()
      let last = bench.sentMessages().last
      check(
        "aNewServerIsUsedByTheNextCommand",
        quiet && last?["command"] as? String == "NextTrack" && last?["accessToken"] as? String == "tok-other"
          && (last?["maxBitrate"] as? NSNumber)?.int64Value == 4_000_000
      )
    }

    // The account's server names no cap, which only a load knows (Auto measures at the send): the cap stays the
    // last load's, so a command from the remote screen does not lift it.
    do {
      let bench = Bench()
      let engine = bench.engine()
      var loadServer = server
      loadServer.maxBitrate = 3_000_000
      engine.load(server: loadServer, request: request) { _ in }
      bench.media.report(snapshot())
      engine.useServer(
        ReceiverServer(serverAddress: server.serverAddress, accessToken: "tok-other", userId: server.userId, receiverName: server.receiverName)
      )
      engine.skipToNext()
      let last = bench.sentMessages().last
      check(
        "aServerWithoutACapKeepsTheCapOfTheLastLoad",
        last?["accessToken"] as? String == "tok-other" && (last?["maxBitrate"] as? NSNumber)?.int64Value == 3_000_000
      )
    }

    do {
      let bench = Bench()
      _ = bench.playing()
      bench.port.deliver(#"{"type":"playbackerror","message":"NotAllowed"}"#)
      check("aBusErrorOutsideALoadReportsItsWireName", bench.delegate.errors == ["playback_failed"])
    }

    // The receiver reports a failed PlaybackInfo with one connectionerror: an error that follows
    // another is a failure of its own, a NoCompatibleStream included.
    do {
      let bench = Bench()
      _ = bench.playing()
      bench.port.deliver(#"{"type":"connectionerror","message":""}"#)
      bench.port.deliver(#"{"type":"playbackerror","message":"NoCompatibleStream"}"#)
      check("anErrorAfterAnotherIsAFailureOfItsOwn", bench.delegate.errors == ["playback_info_failed", "playback_failed"])
    }

    // Reloads and the queue

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.port.deliver(#"{"type":"playbackprogress","data":{"PlayState":{"AudioStreamIndex":2,"SubtitleStreamIndex":5}}}"#)
      engine.reloadCurrentItem()
      let replay = ReceiverPlayRequest(
        items: [ReceiverItem(id: "item-1")], startPositionTicks: 425_000_000, mediaSourceId: "ms-1",
        audioStreamIndex: 2, subtitleStreamIndex: 5
      )
      let expected = (try? ReceiverProtocol.playNow(server: server, request: replay)) ?? [:]
      let sent = bench.sentMessages()
      check("reloadCurrentItemPlaysTheItemAgainWhereItIs", sent.count == 1 && NSDictionary(dictionary: sent[0]).isEqual(to: expected))
    }

    // The receiver's PlayNow replaces its queue: a reload sends the queue the engine cast, from the
    // item the receiver plays.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let album = ReceiverPlayRequest(items: ["t-1", "t-2", "t-3"].map { ReceiverItem(id: $0, type: "Audio") })
      engine.load(server: server, request: album) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1"])), position: 0)
      engine.enqueue(itemIds: ["t-4"])
      bench.media.report(snapshot(customData: ours(["itemId": "t-2", "playSessionId": "ps-2"])), position: 5)
      engine.reloadCurrentItem()
      let options = bench.sentMessages().last?["options"] as? [String: Any] ?? [:]
      let ids = (options["items"] as? [[String: Any]] ?? []).map { $0["Id"] as? String }
      check(
        "aReloadKeepsTheQueueTheEngineCast",
        ids == ["t-1", "t-2", "t-3", "t-4"] && options["startIndex"] as? Int == 1
          && (options["startPositionTicks"] as? NSNumber)?.int64Value == 50_000_000
      )
    }

    // A stop from the TV leaves an idle status that still carries the media, which play() on the
    // media channel cannot resume: Play casts the item again where it stopped. Android's SDK reports
    // the stream at 0 on that status (Task 14, run 12), so the engine keeps its own position there.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled", streamPosition: 0), position: 0)
      let held = close(engine.getCurrentPosition(), 42.5)
      engine.play()
      let sent = bench.sentMessages()
      let options = sent.first?["options"] as? [String: Any] ?? [:]
      let ids = (options["items"] as? [[String: Any]] ?? []).map { $0["Id"] as? String }
      check(
        "playAfterAStopFromTheTvCastsTheItemAgain",
        held && sent.count == 1 && sent[0]["command"] as? String == "PlayNow" && ids == ["item-1"]
          && (options["startPositionTicks"] as? NSNumber)?.int64Value == 425_000_000 && bench.media.calls.isEmpty
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished", streamPosition: 60))
      engine.play()
      let options = bench.sentMessages().first?["options"] as? [String: Any] ?? [:]
      let fromStart = (options["startPositionTicks"] as? NSNumber)?.int64Value == 0
      // Played again: the end it waited for is not one.
      bench.clock.advance(CastEngineConstants.nextItemWaitMs)
      check("playAfterTheItemEndedStartsItAgainFromTheStart", fromStart && bench.delegate.ended == 0)
    }

    // A quality change: the item again where it is, under the envelope's new cap.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var capped = server
      capped.maxBitrate = 4_000_000
      engine.reloadCurrentItem(server: capped)
      let sent = bench.sentMessages()
      check("reloadCurrentItemWithAServerSendsItsCap", sent.count == 1 && (sent[0]["maxBitrate"] as? NSNumber)?.int64Value == 4_000_000)
    }

    func cappedAt(_ bitrate: Int64) -> ReceiverServer {
      var capped = server
      capped.maxBitrate = bitrate
      return capped
    }
    func caps(_ bench: Bench) -> [Int64] {
      bench.sentMessages().map { ($0["maxBitrate"] as? NSNumber)?.int64Value ?? -1 }
    }

    // Between the two streams of a reload the receiver plays nothing: a quality picked then was refused while the
    // menu marked it (bench, 18/11, 2 times out of 2). The last pick goes once the reload on its way has settled and
    // the receiver plays, from where it plays then.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      let held = bench.port.sent.count == 1 && results.isEmpty
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      bench.clock.advance(0)
      let heldWhileLoading = bench.port.sent.count == 1
      bench.media.report(
        snapshot(playerState: "buffering", customData: ours(["playSessionId": "ps-2"]), streamPosition: 42.5), position: 42.5
      )
      let heldWhileBuffering = bench.port.sent.count == 1
      bench.media.report(
        snapshot(customData: ours(["playSessionId": "ps-2"]), streamPosition: 42.5), position: 42.5
      )
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      let sent = heldWhileBuffering && caps(bench) == [8_000_000, 4_000_000]
        && (options?["startPositionTicks"] as? NSNumber)?.int64Value == 425_000_000
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-3"])), position: 0)
      check(
        "aQualityPickedWhileAReloadIsOnItsWayGoesOnceItSettles",
        held && heldWhileLoading && sent && results == ["settled loaded"]
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      engine.reloadCurrentItem(server: cappedAt(2_000_000)) { results.append(describe($0)) }
      let superseded = results == ["settled superseded"]
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2"])), position: 42.5)
      check("onlyTheLastQualityPickedWhileAReloadIsOnItsWayGoes", superseded && caps(bench) == [8_000_000, 2_000_000])
    }

    // A subtitle download waits on its reload before it says applied or failed: a load, a detach or a destroy that
    // drops the reload settles it, or that wait never ends (lot 4 review on #2641).
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      let load = engine.loadRecorded()
      let superseded = results == ["settled superseded"]
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2"])))
      check("aLoadSettlesTheReloadItReplacesAsSuperseded", superseded && load() == ["settled loaded"])
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      engine.shutdown()
      check("aDetachSettlesTheReloadOnItsWayAsSuperseded", results == ["settled superseded"])
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      engine.destroy()
      check("aDestroySettlesTheReloadOnItsWayAsSuperseded", results == ["settled superseded"])
    }

    // The Jellyfin receiver ends the old stream of a reload as cancelled, not interrupted (bench, 09/12), and iOS's SDK
    // can drop its media: the reload's settle publishes no stop before the new stream's status is the engine's, or the
    // remote player, which closes on a stop, closes on a quality change.
    for oldStream in [
      snapshot(playerState: "idle", idleReason: "cancelled"),
      snapshot(playerState: "idle", idleReason: "cancelled", customData: nil, hasMedia: false),
    ] {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var stops: [Bool] = []
      engine.onStateChanged = { stops.append(engine.stopRequested) }
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      bench.media.report(oldStream, position: 0)
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      check(
        "aReloadSettledAfterACancelledStreamPublishesNoStop (media \(oldStream.hasMedia))",
        !stops.isEmpty && !stops.contains(true) && engine.phase == .loading
      )
    }

    // The receiver stops the item it plays before it loads the one a NextTrack or a PreviousTrack asks for, as for a
    // reload: the skip publishes no stop before another item's status is the engine's, or the remote player closes on
    // Next (review of #2646).
    for (name, skip) in [("Next", { (engine: CastEngine) in engine.skipToNext() }), ("Previous", { $0.skipToPrevious() })] {
      for oldStream in [
        snapshot(playerState: "idle", idleReason: "cancelled"),
        snapshot(playerState: "idle", idleReason: "cancelled", customData: nil, hasMedia: false),
      ] {
        let bench = Bench()
        let engine = bench.playing(2)
        var stops: [Bool] = []
        engine.onStateChanged = { stops.append(engine.stopRequested) }
        skip(engine)
        bench.media.report(oldStream, position: 0)
        bench.media.report(
          snapshot(playerState: "loading", customData: ours(["itemId": "item-2", "playSessionId": "ps-2"])), position: 0
        )
        check("a\(name)EndedByACancelledStreamPublishesNoStop (media \(oldStream.hasMedia))", !stops.isEmpty && !stops.contains(true))
      }
    }

    // A skip is a load on its way: the state says so as it goes, not at the receiver's next status (review of #2646).
    for (name, skip) in [("Next", { (engine: CastEngine) in engine.skipToNext() }), ("Previous", { $0.skipToPrevious() })] {
      let bench = Bench()
      let engine = bench.playing(2)
      var phases: [RemotePhase] = []
      engine.onStateChanged = { phases.append(engine.phase) }
      skip(engine)
      check("a\(name)PublishesItsLoadingAsItGoes", phases == [.loading])
    }

    // A skip the receiver never ran, or the channel could not send, holds nothing: a stop from the TV's remote then
    // is a stop.
    do {
      let bench = Bench()
      let engine = bench.playing(2)
      engine.skipToNext()
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      bench.port.sendError = "receiver busy"
      engine.skipToPrevious()
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled"), position: 0)
      bench.clock.advance(CastEngineConstants.stopHoldMs)
      check("aStopAfterASkipThatNeverLoadedIsAStop", engine.stopRequested)
    }

    // Another sender's Next stops the item the receiver plays before it loads the next one, and no send of ours
    // explains that stop: it waits a moment for another item, or the remote player closes between two items (bench,
    // 14/12: the next item loaded 1.6 s after the stop).
    for oldStream in [
      snapshot(playerState: "idle", idleReason: "cancelled"),
      snapshot(playerState: "idle", idleReason: "cancelled", customData: nil, hasMedia: false),
    ] {
      let bench = Bench()
      let engine = bench.playing(2)
      var stops: [Bool] = []
      engine.onStateChanged = { stops.append(engine.stopRequested) }
      bench.media.report(oldStream, position: 0)
      bench.clock.advance(CastEngineConstants.stopHoldMs - 1)
      bench.media.report(
        snapshot(playerState: "loading", customData: ours(["itemId": "item-2", "playSessionId": "ps-2"])), position: 0
      )
      bench.clock.advance(CastEngineConstants.stopHoldMs)
      check(
        "anotherSendersNextEndedByACancelledStreamPublishesNoStop (media \(oldStream.hasMedia))",
        !stops.isEmpty && !stops.contains(true) && engine.phase == .loading
      )
    }

    // No other item within the wait: a stop from the TV's remote, heard once the wait is over.
    do {
      let bench = Bench()
      let engine = bench.playing(2)
      var changes = 0
      engine.onStateChanged = { changes += 1 }
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled"), position: 0)
      let stopped = engine.phase == .stopped
      bench.clock.advance(CastEngineConstants.stopHoldMs - 1)
      let held = !engine.stopRequested
      let before = changes
      bench.clock.advance(1)
      check("aStopNoOtherItemFollowsIsAStopOnceTheWaitIsOver", stopped && held && engine.stopRequested && changes == before + 1)
    }

    // The item a send puts on the TV plays under the cap the menu marks once it has loaded.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-1")])) { _ in }
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      let held = bench.sentMessages().map { $0["command"] as? String ?? "?" } == ["PlayNow"]
      bench.media.report(snapshot(playerState: "loading"), position: 0)
      let heldWhileLoading = bench.port.sent.count == 1
      bench.media.report(snapshot(playerState: "buffering"), position: 0)
      let heldWhileBuffering = bench.port.sent.count == 1
      bench.media.report(snapshot(), position: 0)
      check(
        "aQualityPickedWhileALoadIsOnItsWayGoesOnceItSettles",
        held && heldWhileLoading && heldWhileBuffering
          && bench.sentMessages().map { $0["command"] as? String ?? "?" } == ["PlayNow", "PlayNow"]
          && caps(bench).last == 4_000_000
      )
    }

    // Settled, a reload's new stream reports 0 until the receiver plays it: a second quality picked then went
    // from the start (bench, 18/11, 3 times out of 3). The position stays where the reload asked for until then.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["playSessionId": "ps-2"])), position: 0)
      let held = close(engine.getCurrentPosition(), 42.5)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2"]), streamPosition: 42.7), position: 42.7)
      check(
        "aSettledReloadKeepsItsPositionUntilTheReceiverPlays",
        held && close(engine.getCurrentPosition(), 42.7)
      )
    }

    // A seek while the reloaded stream starts goes elsewhere than the reload's target: the receiver's answer is the
    // place, not the target the position was held on (review, 18/11).
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["playSessionId": "ps-2"])), position: 0)
      engine.seekTo(position: 600)
      bench.media.report(
        snapshot(playerState: "buffering", customData: ours(["playSessionId": "ps-2"]), streamPosition: 600), position: 600
      )
      check("aSeekWhileTheReloadedStreamStartsIsWhereThePositionGoes", close(engine.getCurrentPosition(), 600))
    }

    // A quality picked while the receiver still starts the stream of a settled reload, with nothing on its way,
    // went at once and from 0 (bench, 18/11): it waits for the receiver to play, and goes from there.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      engine.reloadCurrentItem(server: cappedAt(2_000_000))
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["playSessionId": "ps-2"])), position: 0)
      bench.clock.advance(0)
      let held = caps(bench) == [8_000_000]
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2"]), streamPosition: 42.6), position: 42.6)
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      check(
        "aQualityPickedBeforeTheReloadedStreamPlaysGoesOnceItPlays",
        held && caps(bench) == [8_000_000, 2_000_000]
          && (options?["startPositionTicks"] as? NSNumber)?.int64Value == 426_000_000
      )
    }

    // A stall after the receiver has played is not a start: the pick goes at once, from where it plays.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.media.report(snapshot(playerState: "buffering", streamPosition: 42.5), position: 42.5)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      check(
        "aQualityPickedWhileTheReceiverStallsGoesAtOnce",
        caps(bench) == [4_000_000] && (options?["startPositionTicks"] as? NSNumber)?.int64Value == 425_000_000
      )
    }

    // A quality pick waiting for the stream goes under the account's server named since, at its own cap.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      engine.useServer(
        ReceiverServer(
          serverAddress: server.serverAddress, accessToken: "tok-new", userId: server.userId,
          receiverName: server.receiverName, maxBitrate: 2_000_000
        )
      )
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2"]), streamPosition: 42.5), position: 42.5)
      check(
        "aQualityPickWaitingForTheStreamGoesUnderTheServerNamedSince",
        caps(bench) == [8_000_000, 4_000_000]
          && bench.sentMessages().last?["accessToken"] as? String == "tok-new"
      )
    }

    // A quality pick waiting for the stream to start, then the TV stops with nothing loaded: the pick is answered
    // and nothing plays again.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      bench.media.report(snapshot(playerState: "idle", customData: nil, hasMedia: false))
      bench.clock.advance(0)
      check(
        "aQualityPickWaitingWhenTheTvStopsIsAnsweredAndPlaysNothing",
        caps(bench) == [8_000_000] && results.count == 1 && results.first?.hasPrefix("notSent") == true
      )
    }

    // Another send carries the cap of its own envelope, and nothing loaded takes the pick.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")])) { _ in }
      let dropped = results == ["settled superseded"]
      let second = ours(["itemId": "item-2", "playSessionId": "ps-2"])
      bench.media.report(snapshot(playerState: "loading", customData: second), position: 0)
      bench.media.report(snapshot(customData: second), position: 0)
      engine.reloadCurrentItem(server: cappedAt(8_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted", customData: second), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      bench.media.report(snapshot(playerState: "idle", idleReason: "error", customData: second), position: 0)
      bench.clock.advance(0)
      check(
        "aQualityPickedWhileAReloadIsOnItsWayIsDroppedByANewLoadOrAFailure",
        dropped && bench.sentMessages().map { $0["command"] as? String ?? "?" } == ["PlayNow", "PlayNow", "PlayNow"]
          && results.last?.hasPrefix("notSent") == true
      )
    }

    // A quality change mid-list: the receiver's PlayNow replaces its queue, so the reload under the new cap carries
    // the list the engine cast, from the item the TV plays, where it is.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["e-1", "e-2", "e-3"].map { ReceiverItem(id: $0) })) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "e-1"])), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "e-2", "playSessionId": "ps-2"])), position: 5)
      var capped = server
      capped.maxBitrate = 4_000_000
      engine.reloadCurrentItem(server: capped)
      let message = bench.sentMessages().last ?? [:]
      let options = message["options"] as? [String: Any] ?? [:]
      let ids = (options["items"] as? [[String: Any]] ?? []).map { $0["Id"] as? String }
      check(
        "aQualityReloadKeepsTheRestOfTheListAndThePosition",
        ids == ["e-1", "e-2", "e-3"] && (options["startIndex"] as? Int) == 1
          && (options["startPositionTicks"] as? NSNumber)?.int64Value == 50_000_000
          && (message["maxBitrate"] as? NSNumber)?.int64Value == 4_000_000
      )
    }

    // A subtitle the server just downloaded is not among the receiver's loaded tracks: the item plays again where it
    // is with that one, and the menu checks it at once.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.port.deliver(#"{"type":"playbackprogress","data":{"PlayState":{"AudioStreamIndex":2,"SubtitleStreamIndex":5}}}"#)
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9)
      let replay = ReceiverPlayRequest(
        items: [ReceiverItem(id: "item-1")], startPositionTicks: 425_000_000, mediaSourceId: "ms-1",
        audioStreamIndex: 2, subtitleStreamIndex: 9
      )
      let expected = (try? ReceiverProtocol.playNow(server: server, request: replay)) ?? [:]
      let sent = bench.sentMessages()
      check(
        "aReloadCanCarryASubtitleIndex",
        sent.count == 1 && NSDictionary(dictionary: sent[0]).isEqual(to: expected) && subtitle(engine) == 9
      )
    }

    // The server lists the saved file first, so the audio the TV plays takes a new index too: the reload names that
    // one, the old index now being another language, and the menu checks it at once.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.port.deliver(#"{"type":"playbackprogress","data":{"PlayState":{"AudioStreamIndex":2,"SubtitleStreamIndex":5}}}"#)
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 0, audioStreamIndex: 3)
      let sent = bench.sentMessages()
      let options = sent.last?["options"] as? [String: Any]
      check(
        "aSubtitleReloadCanNameTheAudioByItsNewIndex",
        sent.count == 1 && options?["audioStreamIndex"] as? Int == 3 && options?["subtitleStreamIndex"] as? Int == 0
          && audio(engine) == 3
      )
    }

    // A subtitle that waits keeps the audio it named.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["audioStreamIndex": 2])), position: 0)
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 0, audioStreamIndex: 3)
      bench.media.report(snapshot(customData: ours(["audioStreamIndex": 2])), position: 0)
      let sent = bench.sentMessages()
      let options = sent.last?["options"] as? [String: Any]
      check(
        "aSubtitleWaitingKeepsTheAudioItNamed",
        sent.count == 1 && options?["audioStreamIndex"] as? Int == 3 && options?["subtitleStreamIndex"] as? Int == 0
      )
    }

    // Mid-list, that reload carries the list the engine cast, from the item the TV plays, where it is.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["e-1", "e-2", "e-3"].map { ReceiverItem(id: $0) })) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "e-1"])), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "e-2", "playSessionId": "ps-2"])), position: 5)
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9)
      let options = bench.sentMessages().last?["options"] as? [String: Any] ?? [:]
      let ids = (options["items"] as? [[String: Any]] ?? []).map { $0["Id"] as? String }
      check(
        "thatReloadKeepsTheRestOfTheListAndThePosition",
        ids == ["e-1", "e-2", "e-3"] && (options["startIndex"] as? Int) == 1
          && (options["startPositionTicks"] as? NSNumber)?.int64Value == 50_000_000
          && (options["subtitleStreamIndex"] as? Int) == 9
      )
    }

    // A downloaded subtitle applied while the receiver starts a stream waits its turn, as a quality reload does: sent
    // at once, it went over the stream on its way.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      var results: [CastLoadResult] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append($0) }
      let waited = bench.sentMessages().isEmpty
      bench.media.report(snapshot(customData: ours(["subtitleStreamIndex": -1])), position: 0)
      let sent = bench.sentMessages()
      let options = sent.last?["options"] as? [String: Any]
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "subtitleStreamIndex": 9])), position: 0)
      var loaded = false
      if results.count == 1, case .settled(.loaded) = results[0] { loaded = true }
      check(
        "aSubtitleReloadWhileTheReceiverStartsWaitsItsTurn",
        waited && sent.map { $0["command"] as? String } == ["PlayNow"] && options?["subtitleStreamIndex"] as? Int == 9
          && loaded
      )
    }

    // A quality and a downloaded subtitle both waiting go as one reload, under the new cap with the subtitle, and each
    // hears how it went.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      var capped = server
      capped.maxBitrate = 4_000_000
      var results: [String] = []
      engine.reloadCurrentItem(server: capped) { results.append("quality \($0)") }
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append("subtitle \($0)") }
      bench.media.report(snapshot(customData: ours(["subtitleStreamIndex": -1])), position: 0)
      let sent = bench.sentMessages()
      let options = sent.last?["options"] as? [String: Any]
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "subtitleStreamIndex": 9])), position: 0)
      let loaded = "\(CastLoadResult.settled(.loaded))"
      check(
        "aQualityAndASubtitleWaitingGoAsOneReload",
        sent.map { $0["command"] as? String } == ["PlayNow"]
          && (sent.last?["maxBitrate"] as? NSNumber)?.int64Value == 4_000_000
          && options?["subtitleStreamIndex"] as? Int == 9
          && results == ["quality \(loaded)", "subtitle \(loaded)"]
      )
    }

    // A subtitle waits for the film it was downloaded for: its index is that film's, and names another track, or none,
    // on the one the TV went on to. A quality waiting with it still goes.
    let item2Playing = snapshot(customData: ours(["itemId": "item-2", "playSessionId": "ps-2"]))
    /// A started engine whose receiver loads our item: what is asked now waits.
    func starting(_ bench: Bench) -> CastEngine {
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading"), position: 0)
      return engine
    }
    func sentSubtitle(_ bench: Bench) -> Int? {
      (bench.sentMessages().last?["options"] as? [String: Any])?["subtitleStreamIndex"] as? Int
    }

    do {
      let bench = Bench()
      let engine = starting(bench)
      var results: [String] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append(describe($0)) }
      bench.media.report(item2Playing, position: 0)
      check("aSubtitleWaitingIsNotPutOnAnotherFilm", bench.port.sent.isEmpty && results == ["settled superseded"])
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      var results: [String] = []
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")])) { _ in }
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append(describe($0)) }
      bench.media.report(item2Playing, position: 0)
      bench.clock.advance(0)
      check(
        "aSubtitleAskedAsAnotherFilmLoadsIsNotPutOnThatFilm",
        bench.port.sent.count == 1 && results == ["settled superseded"]
      )
    }

    do {
      let bench = Bench()
      let engine = starting(bench)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append("quality \(describe($0))") }
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append("subtitle \(describe($0))") }
      bench.media.report(item2Playing, position: 0)
      check(
        "aQualityWaitingWithAnotherFilmsSubtitleGoesAlone",
        caps(bench) == [4_000_000] && sentSubtitle(bench) == 3 && results == ["subtitle settled superseded"]
      )
    }

    // The subtitle sheet shows the download in progress until it is answered: a receiver that never plays is an answer
    // too, once a load's time has passed.
    do {
      let bench = Bench()
      let engine = starting(bench)
      var results: [String] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append(describe($0)) }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      let answered = results == ["settled \(ReceiverLoadOutcome.timedOut.wireName)"]
      bench.media.report(snapshot(), position: 0)
      check("aSubtitleWaitingForAReceiverThatNeverPlaysTimesOut", answered && bench.port.sent.isEmpty)
    }

    do {
      let bench = Bench()
      let engine = starting(bench)
      var results: [String] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append("subtitle \(describe($0))") }
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append("quality \(describe($0))") }
      engine.useServer(server)
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      let answered = results == ["subtitle settled \(ReceiverLoadOutcome.timedOut.wireName)"]
      bench.media.report(snapshot(), position: 0)
      check(
        "aQualityStillGoesOnceTheSubtitleWaitingWithItTimedOut",
        answered && caps(bench) == [4_000_000] && sentSubtitle(bench) == 3
      )
    }

    do {
      let bench = Bench()
      let engine = starting(bench)
      var results: [String] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 8) { results.append("first \(describe($0))") }
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append("second \(describe($0))") }
      bench.media.report(snapshot(), position: 0)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "subtitleStreamIndex": 9])), position: 0)
      // The engine's own tick is the one timer left.
      check(
        "aSubtitleSentInTimeOrReplacedLeavesNoTimerBehind",
        bench.clock.pending == 1 && results == ["first settled superseded", "second settled loaded"]
      )
    }

    // A server named while a quality and a subtitle wait for the stream renews the account of both: the subtitle
    // still goes with the reload, under the new token.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.media.report(snapshot(playerState: "loading", customData: ours(["subtitleStreamIndex": -1])), position: 0)
      var capped = server
      capped.maxBitrate = 4_000_000
      var results: [String] = []
      engine.reloadCurrentItem(server: capped) { results.append("quality \($0)") }
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append("subtitle \($0)") }
      engine.useServer(
        ReceiverServer(
          serverAddress: server.serverAddress, accessToken: "tok-new", userId: server.userId,
          receiverName: server.receiverName, maxBitrate: 2_000_000
        )
      )
      bench.media.report(snapshot(customData: ours(["subtitleStreamIndex": -1])), position: 0)
      let sent = bench.sentMessages()
      let options = sent.last?["options"] as? [String: Any]
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "subtitleStreamIndex": 9])), position: 0)
      let loaded = "\(CastLoadResult.settled(.loaded))"
      check(
        "aQualityAndASubtitleWaitingGoUnderTheServerNamedSince",
        sent.count == 1 && sent.last?["accessToken"] as? String == "tok-new"
          && (sent.last?["maxBitrate"] as? NSNumber)?.int64Value == 4_000_000
          && options?["subtitleStreamIndex"] as? Int == 9
          && results == ["quality \(loaded)", "subtitle \(loaded)"]
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      var results: [String] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append(describe($0)) }
      _ = engine.loadRecorded()
      bench.media.report(snapshot())
      check("aNewLoadSupersedesTheReloadWithoutUndoingItsTrack", results == ["settled superseded"] && subtitle(engine) == 9)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      var results: [String] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append(describe($0)) }
      engine.shutdown()
      check("detachingSupersedesTheReload", results == ["settled superseded"] && subtitle(engine) == 9)
    }

    // The sheet that asked for that subtitle hears whether the TV played it: a refusal and a message the channel could
    // not send are no success.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [CastLoadResult] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append($0) }
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "subtitleStreamIndex": 9])))
      var loaded = false
      if results.count == 1, case .settled(.loaded) = results[0] { loaded = true }
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append($0) }
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      var refused = false
      if results.count == 2, case .settled(.failed) = results[1] { refused = true }
      bench.port.sendError = "receiver busy"
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append($0) }
      var unsent = false
      if results.count == 3, case .notSent("receiver busy") = results[2] { unsent = true }
      check("aSubtitleReloadSaysWhetherTheTvPlayedIt", loaded && refused && unsent)
    }

    // Stopped from the TV, nothing is loaded to play again: no PlayNow, and the sheet hears it.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled", streamPosition: 0), position: 0)
      var results: [CastLoadResult] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append($0) }
      var unsent = false
      if results.count == 1, case .notSent = results[0] { unsent = true }
      check("aSubtitleReloadWithNothingLoadedSaysSo", bench.sentMessages().isEmpty && unsent)
    }

    // A subtitle reload names no cap, as useServer: the TV keeps the one the last load or reload named.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var uncapped = server
      uncapped.maxBitrate = nil
      engine.reloadCurrentItem(server: uncapped, subtitleStreamIndex: 9)
      let sent = bench.sentMessages()
      check("aSubtitleReloadKeepsTheCapTheTvHas", sent.count == 1 && (sent[0]["maxBitrate"] as? NSNumber)?.int64Value == 8_000_000)
    }

    // A quality the TV never took leaves it on the cap it plays: a subtitle reload after it sent the refused cap while
    // the menu still marked the one before (review of #2641).
    func capOfASubtitleReload(_ bench: Bench, _ engine: CastEngine) -> Int64? {
      bench.port.sendError = nil
      var uncapped = server
      uncapped.maxBitrate = nil
      let before = bench.sentMessages().count
      engine.reloadCurrentItem(server: uncapped, subtitleStreamIndex: 9)
      // The reload's own PlayNow: a reload that sent nothing would read the cap of a message sent before it.
      let sent = bench.sentMessages().dropFirst(before)
      guard sent.count == 1, let message = sent.first, message["command"] as? String == "PlayNow",
        (message["options"] as? [String: Any])?["subtitleStreamIndex"] as? Int == 9
      else { return nil }
      return (message["maxBitrate"] as? NSNumber)?.int64Value
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.port.sendError = "No Cast session to send on"
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      check("aQualityReloadTheChannelCannotSendGivesTheCapBack", capOfASubtitleReload(bench, engine) == 8_000_000)
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      check("aQualityReloadTheReceiverFailsGivesTheCapBack", capOfASubtitleReload(bench, engine) == 8_000_000)
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      check("aQualityReloadThatTimesOutGivesTheCapBack", capOfASubtitleReload(bench, engine) == 8_000_000)
    }

    // Only the cap goes back: the account set while the reload was on its way stays.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      engine.useServer(
        ReceiverServer(serverAddress: server.serverAddress, accessToken: "tok-new", userId: server.userId, receiverName: server.receiverName)
      )
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      engine.reloadCurrentItem()
      let last = bench.sentMessages().last
      check(
        "aFailedQualityReloadKeepsTheAccountSetSince",
        (last?["maxBitrate"] as? NSNumber)?.int64Value == 8_000_000 && last?["accessToken"] as? String == "tok-new"
      )
    }

    // A subtitle downloaded while a quality reload is on its way waits for it: when the TV does not take that quality,
    // the subtitle goes under the cap the TV plays, not the one the pick claimed.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      var results: [String] = []
      engine.reloadCurrentItem(server: cappedAt(4_000_000)) { results.append(describe($0)) }
      var uncapped = server
      uncapped.maxBitrate = nil
      engine.reloadCurrentItem(server: uncapped, subtitleStreamIndex: 9)
      let waited = caps(bench) == [4_000_000]
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      bench.clock.advance(0)
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      check(
        "aSubtitleReloadOverAQualityReloadOnItsWayGoesUnderTheTvsCap",
        waited && caps(bench) == [4_000_000, 8_000_000] && options?["subtitleStreamIndex"] as? Int == 9
          && results.count == 1 && results[0].hasPrefix("settled failed")
      )
    }

    // Only a PlayNow replaces the quality PlayNow already sent. A track message, the next item of the queue that PlayNow
    // gave, or a load the channel refused leave the receiver on it: its cap stays the engine's.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      engine.setAudioTrack(2)
      check(
        "anAudioChangeOverAQualityReloadOnItsWayKeepsItsCap",
        (bench.sentMessages().last?["maxBitrate"] as? NSNumber)?.int64Value == 4_000_000
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      bench.media.report(snapshot(customData: ours(["itemId": "item-2", "playSessionId": "ps-9"])), position: 0)
      check("theNextItemOverAQualityReloadOnItsWayKeepsItsCap", capOfASubtitleReload(bench, engine) == 4_000_000)
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      bench.port.sendError = "receiver busy"
      engine.load(server: cappedAt(2_000_000), request: ReceiverPlayRequest(items: [ReceiverItem(id: "x-1")])) { _ in }
      check("aRefusedLoadOverASentQualityReloadKeepsItsCap", capOfASubtitleReload(bench, engine) == 4_000_000)
    }

    // A pick that waited goes under its own cap: when it fails, the cap goes back to the one the reload before it
    // loaded, not to the one before that.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(6_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      bench.clock.advance(0)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2"])), position: 42.5)
      bench.clock.advance(0)
      let bothSent = caps(bench) == [6_000_000, 4_000_000]
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      check(
        "aQueuedQualityReloadThatFailsGivesBackTheCapLoadedBeforeIt",
        bothSent && capOfASubtitleReload(bench, engine) == 6_000_000
      )
    }

    // A quality and a subtitle that waited go as one reload under the pick's cap: when the TV does not take it, the cap
    // goes back as for a quality alone.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.reloadCurrentItem(server: cappedAt(6_000_000))
      bench.media.report(snapshot(playerState: "idle", idleReason: "interrupted"), position: 0)
      engine.reloadCurrentItem(server: cappedAt(4_000_000))
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9)
      bench.media.report(snapshot(playerState: "loading", customData: ours(["playSessionId": "ps-2"])), position: 0)
      bench.clock.advance(0)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2"])), position: 42.5)
      bench.clock.advance(0)
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      let bothSent = caps(bench) == [6_000_000, 4_000_000] && options?["subtitleStreamIndex"] as? Int == 9
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      check(
        "aQueuedQualityAndSubtitleThatFailGiveBackTheCapLoadedBeforeThem",
        bothSent && capOfASubtitleReload(bench, engine) == 6_000_000
      )
    }

    // A window the channel could not send is not on the receiver: a reload leaves it out.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["t-1", "t-2"].map { ReceiverItem(id: $0, type: "Audio") })) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1"])), position: 0)
      bench.port.sendError = "receiver busy"
      engine.enqueue(itemIds: ["t-3"])
      bench.port.sendError = nil
      engine.reloadCurrentItem()
      let options = bench.sentMessages().last?["options"] as? [String: Any] ?? [:]
      let ids = (options["items"] as? [[String: Any]] ?? []).map { $0["Id"] as? String }
      check("aPlayLastTheChannelCannotSendStaysOutOfTheReplayQueue", ids == ["t-1", "t-2"])
    }

    do {
      let bench = Bench()
      let engine = bench.playing(2)
      engine.skipToNext()
      engine.skipToPrevious()
      let skips = bench.commands() == ["NextTrack {}", "PreviousTrack {}"]
      engine.enqueue(itemIds: (0..<250).map { "id-\($0)" })
      let appended = Array(bench.sentMessages().dropFirst(2))
      let sizes = appended.map { (($0["options"] as? [String: Any])?["items"] as? [Any])?.count ?? -1 }
      let first = ((appended.first?["options"] as? [String: Any])?["items"] as? [[String: Any]])?.first ?? [:]
      check(
        "queueCommandsReachTheReceiver",
        skips && appended.map { $0["command"] as? String } == ["PlayLast", "PlayLast", "PlayLast"] && sizes == [100, 100, 50]
          && NSDictionary(dictionary: first).isEqual(to: ["Id": "id-0", "IsFolder": false])
      )
    }

    // The receiver never goes back to the start of the item it plays: past three seconds the engine
    // seeks there, as the chrome's own previous does.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      engine.skipToPrevious()
      check("aPreviousPastThreeSecondsRestartsTheItem", bench.media.seeks == [0] && bench.port.sent.isEmpty)
    }

    // An item the receiver cannot seek in has no start to go back to: Previous goes to the item before.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["canSeek": false])
      engine.skipToPrevious()
      check("aPreviousOnAnItemThatCannotSeekGoesToTheItemBefore", bench.commands() == ["PreviousTrack {}"])
    }

    do {
      let bench = Bench()
      let engine = bench.playing(2)
      bench.port.sendError = "receiver busy"
      engine.skipToNext()
      engine.skipToPrevious()
      engine.enqueue(itemIds: ["id-1"])
      check("aQueueCommandTheChannelCannotSendIsReported", bench.delegate.errors == Array(repeating: "receiver busy", count: 3))
    }

    // The end of an item

    // Vigilance 4: after IDLE + FINISHED the receiver fetches the next item before it buffers.
    do {
      let bench = Bench()
      _ = bench.playing()
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished"))
      bench.clock.advance(14_999)
      let notYet = bench.delegate.ended == 0
      bench.clock.advance(1)
      check("aFinishedItemWithNoNextEndsAfterFifteenSeconds", notYet && bench.delegate.ended == 1)
    }

    do {
      let bench = Bench()
      _ = bench.playing()
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished"))
      bench.clock.advance(5_000)
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["itemId": "item-2", "playSessionId": "ps-2"])))
      bench.clock.advance(15_000)
      check("aNextItemWithinTheWaitCancelsTheEnd", bench.delegate.ended == 0)
    }

    func finishedLast(of items: [ReceiverItem], hasMedia: Bool = true) -> (Bench, CastEngine) {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: items)) { _ in }
      for (index, item) in items.enumerated() {
        bench.media.report(snapshot(customData: ours(["itemId": item.id ?? "", "playSessionId": "ps-\(index)"])), position: 0)
      }
      let last = ours(["itemId": items.last?.id ?? "", "playSessionId": "ps-\(items.count - 1)"])
      bench.media.report(
        snapshot(playerState: "idle", idleReason: "finished", customData: hasMedia ? last : nil, hasMedia: hasMedia), position: 0)
      return (bench, engine)
    }

    // The receiver has nothing to fetch after the last item of the queue this engine cast: waiting for
    // one held a spinner on Play for fifteen seconds before the end.
    do {
      let (bench, engine) = finishedLast(of: ["e-1", "e-2"].map { ReceiverItem(id: $0, type: "Episode") })
      bench.clock.advance(0)
      check("theLastItemOfTheQueueItCastEndsAtOnce", engine.phase == .ended && bench.delegate.ended == 1)
    }

    do {
      let (bench, engine) = finishedLast(of: [ReceiverItem(id: "e-1")], hasMedia: false)
      bench.clock.advance(0)
      check("aLoneEpisodeWithoutItsTypeEndsAtOnce", engine.phase == .ended && bench.delegate.ended == 1)
    }

    // The receiver unfolds a lone typed episode into its series: the next episode is on its way.
    do {
      let (bench, engine) = finishedLast(of: [ReceiverItem(id: "e-1", type: "Episode")])
      bench.clock.advance(0)
      let between = engine.phase == .between
      bench.clock.advance(CastEngineConstants.nextItemWaitMs)
      check("aLoneEpisodeWithItsTypeWaitsForTheNextOne", between && bench.delegate.ended == 1)
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      let episodes = ["e-1", "e-2"].map { ReceiverItem(id: $0, type: "Episode") }
      engine.load(server: server, request: ReceiverPlayRequest(items: episodes)) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "e-1", "playSessionId": "ps-0"])), position: 0)
      bench.media.report(
        snapshot(playerState: "idle", idleReason: "finished", customData: ours(["itemId": "e-1", "playSessionId": "ps-0"])), position: 0)
      bench.clock.advance(0)
      check("anItemWithOneAfterItInTheQueueWaitsForIt", engine.phase == .between && bench.delegate.ended == 0)
    }

    // iOS only: the SDK reports a finished item without its media, then forgets the status (the bench,
    // 17/11, within the second). The end stays, and the next episode card with it.
    do {
      let (bench, engine) = finishedLast(of: [ReceiverItem(id: "e-1")], hasMedia: false)
      bench.clock.advance(0)
      bench.media.reportNoStatus()
      check("anEndOutlivesTheStatusTheSdkForgets", engine.phase == .ended && bench.delegate.ended == 1)
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      let episodes = ["e-1", "e-2"].map { ReceiverItem(id: $0, type: "Episode") }
      engine.load(server: server, request: ReceiverPlayRequest(items: episodes)) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "e-1", "playSessionId": "ps-0"])), position: 0)
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished", customData: nil, hasMedia: false), position: 0)
      bench.media.reportNoStatus()
      check("aWaitForTheNextItemOutlivesTheStatusTheSdkForgets", engine.phase == .between)
    }

    // The session's life

    do {
      let bench = Bench()
      let engine = bench.playing()
      let results = engine.loadRecorded()
      bench.source.listener?.castSessionDidSuspend(sessionId: "session-1")
      check(
        "aSuspendKeepsTheStateAndShowsLoading",
        bench.delegate.loadings.last == true && engine.currentItemId == "item-1" && results().isEmpty
      )
    }

    do {
      let bench = Bench()
      _ = bench.playing()
      bench.source.listener?.castSessionDidSuspend(sessionId: "session-1")
      let media2 = FakeMedia()
      bench.source.listener?.castSessionDidResume(FakeSession(media: media2))
      check(
        "aResumeRebindsTheNewMediaClientAndRefreshes",
        bench.media.listener == nil && media2.listener != nil && media2.statusRequests == 1
      )
    }

    do {
      let bench = Bench()
      _ = bench.playing()
      bench.source.listener?.castSessionDidSuspend(sessionId: "session-1")
      let media2 = FakeMedia()
      bench.source.listener?.castSessionDidResume(FakeSession(media: media2))
      media2.report(snapshot(playerState: "idle", customData: nil, hasMedia: false))
      check("aResumeOntoAReceiverThatStoppedEndsTheLoading", bench.delegate.loadings == [false, true, false])
    }

    // Vigilance 1: a status the replaced media client had queued arrives after the new binding.
    do {
      let bench = Bench()
      let engine = bench.playing()
      let pausesBefore = bench.delegate.pauses
      let stale = bench.media.listener
      bench.source.listener?.castSessionDidResume(FakeSession(media: FakeMedia()))
      bench.media.status = snapshot(playerState: "paused", customData: ours(["playSessionId": "ps-9"]))
      stale?.castMediaDidUpdateStatus()
      check(
        "aStatusFromTheMediaClientBeforeTheResumeIsIgnored",
        stale != nil && bench.delegate.pauses == pausesBefore && engine.currentItemId == "item-1"
      )
    }

    // The receiver sends its bus to the last sender that spoke: after a resume, a load's engine has
    // to speak first to hear the receiver again (spec §8, risk 6). The receiver applies the envelope of
    // every message, whatever its command, so it speaks once a status shows an item it cast: on
    // another sender's item, the SetVolume switched the receiver's server and token to this one's.
    do {
      let bench = Bench()
      _ = bench.engine().loadRecorded()
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      let beforeStatus = port2.sent.isEmpty
      bench.media.report(snapshot(), position: 0)
      bench.media.report(snapshot(), position: 1)
      let sent = port2.sent.compactMap { try? JSONSerialization.jsonObject(with: Data($0.text.utf8)) as? [String: Any] }
      check(
        "aResumeAfterALoadReclaimsTheBusOnceTheReceiverShowsItsItem",
        beforeStatus && sent.count == 1 && sent[0]["command"] as? String == "SetVolume"
          && (sent[0]["options"] as? [String: Any])?.isEmpty == true
      )
    }

    do {
      let bench = Bench()
      _ = bench.engine().loadRecorded()
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      bench.media.report(snapshot(customData: ours(["itemId": "item-9", "playSessionId": "ps-9"])), position: 0)
      check("aResumeOntoAnotherSendersItemReclaimsNothing", port2.sent.isEmpty)
    }

    do {
      let bench = Bench()
      _ = bench.playing()
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      check("aResumeWithoutALoadSendsNothing", port2.sent.isEmpty)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      let binding = RecordingBinding()
      engine.bindingListener = binding
      bench.source.listener?.castSessionDidResume(FakeSession(sessionId: "session-2"))
      check("aResumeOnAnotherSessionLosesTheBinding", binding.lost == ["session-1 The Cast session was replaced"])
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      let binding = RecordingBinding()
      engine.bindingListener = binding
      let results = engine.loadRecorded()
      bench.source.listener?.castSessionDidEnd(sessionId: "session-1", error: nil)
      check(
        "theSessionEndingSupersedesThePendingLoadAndLosesTheBinding",
        results() == ["settled superseded"] && binding.lost == ["session-1 nil"]
      )
    }

    // Seen on an Android device (Task 14, run 4): a session forgets its id once the SDK ends it, after a
    // suspend it could not resume. The end may come without an id or with the one the binding had.
    do {
      let bench = Bench()
      let engine = bench.playing()
      let binding = RecordingBinding()
      engine.bindingListener = binding
      bench.source.listener?.castSessionDidSuspend(sessionId: "session-1")
      bench.session.sessionId = nil
      bench.source.listener?.castSessionDidEnd(sessionId: nil, error: "Network error")
      check(
        "aSessionThatForgetsItsIdWhenItEndsStillLosesTheBinding",
        binding.lost == ["session-1 Network error"] && bench.media.listener == nil
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      let binding = RecordingBinding()
      engine.bindingListener = binding
      bench.session.sessionId = nil
      bench.source.listener?.castSessionDidEnd(sessionId: "session-1", error: "Network error")
      check("anEndUnderTheBoundIdLosesTheBindingOnceTheSessionForgotIt", binding.lost == ["session-1 Network error"])
    }

    // The SDK reports every session: another one's suspend or end leaves this binding alone.
    do {
      let bench = Bench()
      let engine = bench.playing()
      let binding = RecordingBinding()
      engine.bindingListener = binding
      bench.source.listener?.castSessionDidSuspend(sessionId: "session-9")
      bench.source.listener?.castSessionDidEnd(sessionId: "session-9", error: "Network error")
      check(
        "anotherSessionsSuspendOrEndLeavesTheBinding",
        binding.lost.isEmpty && bench.delegate.loadings == [false] && bench.media.listener != nil
      )
    }

    // A report without an id is the bound session's only once that session forgot its own: iOS reports
    // a session that failed to start without one.
    do {
      let bench = Bench()
      let engine = bench.playing()
      let binding = RecordingBinding()
      engine.bindingListener = binding
      bench.source.listener?.castSessionDidSuspend(sessionId: nil)
      bench.source.listener?.castSessionDidEnd(sessionId: nil, error: "Failed to start")
      check(
        "aSuspendOrEndWithoutAnIdLeavesABindingWhoseSessionKeepsItsId",
        binding.lost.isEmpty && bench.delegate.loadings == [false]
      )
    }

    // The device proof reads these lines (e2e/suites/cast/README.md): transitions, never a message.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.seekTo(position: 10, exact: false)
      engine.setAudioTrack(2)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "audioStreamIndex": 2])), position: 10)
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")])) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "item-2", "playSessionId": "ps-3", "canClientSeek": false])))
      engine.seekTo(position: 20, exact: false)
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished", customData: nil, hasMedia: false))
      bench.source.listener?.castSessionDidEnd(sessionId: "session-1", error: nil)
      check(
        "logsEachTransitionTheDeviceProofReads",
        bench.logs == [
          "bound to session session-1",
          "status playing playSession=ps-1 playMethod=Transcode canClientSeek=true",
          "seek 10.0 path=media",
          "send SetAudioStreamIndex",
          "reload settled loaded",
          "status playing playSession=ps-2 playMethod=Transcode canClientSeek=true",
          "send PlayNow",
          "status playing playSession=ps-3 playMethod=Transcode canClientSeek=false",
          "load settled loaded",
          "seek 20.0 path=bus",
          "send Seek",
          "idle finished, end of the queue",
          "media dropped on idle finished",
          "binding lost session=session-1 error=nil",
          "detached from session session-1",
        ]
      )
    }

    // iOS cannot tell who launched the receiver app: media there at the binding means another sender
    // spoke first, nothing there means it is not known (spec §5.4).
    do {
      let empty = Bench()
      let unknown = empty.engine().receiverIdentityIsOurs == nil
      let taken = Bench()
      taken.media.status = snapshot(customData: ours())
      check(
        "identityIsUnknownOnAnEmptyReceiverAndNotOursWhenMediaWasThere",
        unknown && taken.engine().receiverIdentityIsOurs == false
      )
    }

    // The debug probe on the real engine and fake ports: each step reaches the receiver through the
    // channel the engine picks for it, in the order and at the offsets the device proof reads them.
    do {
      let bench = Bench()
      let engine = bench.playing()
      let script = CastEngineProbeScript(engine: engine, server: server, deliver: bench.clock.deliver, log: { [unowned bench] in bench.logs.append($0) })
      withExtendedLifetime(script) {
        script.run()
        bench.clock.advance(80_000)
      }
      let sent = bench.sentMessages()
      let volumes = bench.session.volumes
      check(
        "runsEveryStepOnTheRealEngineInOrder",
        bench.media.calls == ["pause", "play"]
          // No status follows the reloads, so the position they hold stays at 42.5.
          && bench.media.seeks == [72.5, 72.5]
          && volumes.count == 2 && close(volumes[0], 0.4) && close(volumes[1], 0.5)
          // Next before the capped reload: the probe's engine has no queue, so that PlayNow leaves the
          // receiver its item alone.
          && sent.map { $0["command"] as? String ?? "?" } == ["SetAudioStreamIndex", "SetSubtitleStreamIndex", "NextTrack", "PlayNow"]
          && (sent[3]["maxBitrate"] as? NSNumber)?.int64Value == 192_000
          && (sent[3]["options"] as? [String: Any])?["mediaSourceId"] as? String == "ms-1"
          && bench.media.listener == nil
          && bench.logs.filter { $0.hasPrefix("step ") } == CastEngineProbeScript.steps.map { "step \($0.1)" }
          && !bench.logs.contains { $0.contains("tok-123") }
      )
    }

    // A direct stream of a FLAC track reports no audio index (Google TV Streamer, run 17): the step asked the
    // receiver for track -1, and it stopped on a playback error that left the rest of the run nothing to drive.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["audioStreamIndex": NSNull()])
      let script = CastEngineProbeScript(engine: engine, server: server, deliver: bench.clock.deliver, log: { [unowned bench] in bench.logs.append($0) })
      withExtendedLifetime(script) {
        script.run()
        bench.clock.advance(30_000)
      }
      check(
        "anItemWithoutAKnownAudioTrackSkipsTheAudioReload",
        !commandsSent(on: bench.port).contains("SetAudioStreamIndex")
          && bench.logs.contains("audio-reload skipped, no audio track known")
      )
    }

    // Without an item in the PlayNow, nothing tells the TV's media from what JS loaded: no script.
    do {
      let bench = Bench()
      bench.hub.attach(bench.port)
      let probe = CastEngineProbe(
        hub: bench.hub,
        makeEngine: { [unowned bench] in
          CastEngine(server: $0, sessions: bench.source, hub: bench.hub, deliver: bench.clock.deliver, log: { bench.logs.append($0) })
        },
        deliver: bench.clock.deliver,
        log: { [unowned bench] in bench.logs.append($0) }
      )
      let playNow = json(ReceiverProtocol.message(command: "PlayNow", server: server, options: ["items": [Any]()]))
      withExtendedLifetime(probe) {
        probe.arm()
        bench.hub.send(namespace: ReceiverProtocol.namespace, text: playNow) { _ in }
        bench.clock.advance(0)
        bench.media.report(snapshot(customData: nil), position: 10)
        bench.clock.advance(10_000)
      }
      check("aPlayNowWithoutAnItemNeverStartsTheScript", !bench.logs.contains { $0.hasPrefix("step ") })
    }

    // The probe arms on the hub: the first PlayNow JS sends binds one engine, on the server the
    // message named, and the script starts at the first playing of that item.
    do {
      let bench = Bench()
      bench.hub.attach(bench.port)
      var made: [ReceiverServer] = []
      let probe = CastEngineProbe(
        hub: bench.hub,
        makeEngine: { [unowned bench] in
          made.append($0)
          return CastEngine(server: $0, sessions: bench.source, hub: bench.hub, deliver: bench.clock.deliver, log: { bench.logs.append($0) })
        },
        deliver: bench.clock.deliver,
        log: { [unowned bench] in bench.logs.append($0) }
      )
      let playNow = json((try? ReceiverProtocol.playNow(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-1")]))) ?? [:])
      var bound = false
      var waited = false
      var started = false
      withExtendedLifetime(probe) {
        probe.arm()
        bench.hub.send(namespace: ReceiverProtocol.namespace, text: playNow) { _ in }
        bench.hub.send(namespace: ReceiverProtocol.namespace, text: playNow) { _ in }
        bench.clock.advance(0)
        // One engine per arming, on the server the message named.
        bound = made.count == 1 && made[0].serverAddress == server.serverAddress && made[0].accessToken == server.accessToken
          && made[0].userId == server.userId && made[0].receiverName == server.receiverName && made[0].receiverId == server.receiverId
          && made[0].maxBitrate == server.maxBitrate
          && bench.media.listener != nil
        // What the TV played before is not the item JS loads.
        bench.media.report(snapshot(customData: ours(["itemId": "item-0", "playSessionId": "ps-0"])), position: 10)
        bench.clock.advance(5_000)
        waited = bench.media.calls.isEmpty
        bench.media.report(snapshot(), position: 42.5)
        bench.clock.advance(5_000)
        started = bench.media.calls == ["pause"]
        bench.clock.advance(75_000)
      }
      check(
        "theFirstPlayNowJsSendsBindsOneEngineThatRunsTheScriptAtThatItem",
        bound && waited && started
          // The detach step ends the run: the engine lets go and the hub stops reporting sends.
          && bench.media.listener == nil && bench.hub.sendObserver == nil
          && bench.logs.filter { $0.hasPrefix("bus sent ") }
            == ["PlayNow", "PlayNow", "SetAudioStreamIndex", "SetSubtitleStreamIndex", "NextTrack", "PlayNow"].map { "bus sent \($0)" }
          && !bench.logs.contains { $0.contains("tok-123") }
      )
    }

    // A skip, or any move of the receiver to another item, while a reload of the old one waits: the
    // reload only settles on a status of its own item, and the position stayed on its target with the
    // loading on for thirty seconds, then reported a timeout.
    do {
      let bench = Bench()
      let engine = bench.playing(12.5, reloadable)
      engine.seekTo(position: 125.6, exact: false)
      engine.skipToNext()
      bench.media.report(snapshot(customData: ours(["itemId": "track-2", "playSessionId": "ps-4"])), position: 3)
      let position = engine.getCurrentPosition()
      let loading = bench.delegate.loadings.last
      bench.clock.advance(30_000)
      check("anotherItemOnTheReceiverEndsAReloadOfTheOldOne", close(position, 3) && loading == false && bench.delegate.errors.isEmpty)
    }

    // What acts on the item on screen waits for a load on its way: a quality change cast the old item
    // again over the queue the load had just sent, and a track change or a seek reached the old item.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")])) { _ in }
      engine.reloadCurrentItem()
      engine.setAudioTrack(2)
      engine.seekTo(position: 10, exact: false)
      check(
        "theItemCommandsWaitForAPendingLoad",
        bench.sentMessages().map { $0["command"] as? String ?? "?" } == ["PlayNow"] && bench.media.seeks.isEmpty
      )
    }

    // After a finished item the receiver fetches the next one of the queue this engine cast: Play in
    // that gap cast the finished item again from its start, racing the receiver's own next.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["t-1", "t-2"].map { ReceiverItem(id: $0, type: "Audio") })) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1"])), position: 0)
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished", customData: ours(["itemId": "t-1"])), position: 0)
      let before = bench.port.sent.count
      engine.play()
      check("playWhileTheNextItemOfTheQueueIsOnItsWayCastsNothing", bench.port.sent.count == before)
    }

    // A PlayNow the channel did not take leaves the receiver on its queue, under its server: a reload
    // after it cast the unsent queue's item alone, under the unsent envelope.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["t-1", "t-2", "t-3"].map { ReceiverItem(id: $0, type: "Audio") })) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-2", "playSessionId": "ps-2"])), position: 5)
      bench.port.sendError = "receiver busy"
      let other = ReceiverServer(
        serverAddress: "https://jellyfin.example.test", accessToken: "tok-other", userId: "user-1",
        receiverName: "Living Room TV", maxBitrate: 8_000_000
      )
      engine.load(server: other, request: ReceiverPlayRequest(items: ["x-1", "x-2"].map { ReceiverItem(id: $0) })) { _ in }
      bench.port.sendError = nil
      engine.reloadCurrentItem()
      let last = bench.sentMessages().last
      let options = last?["options"] as? [String: Any]
      let ids = (options?["items"] as? [[String: Any]])?.compactMap { $0["Id"] as? String }
      check(
        "aLoadThatIsNotSentKeepsTheQueueAndTheServerTheReceiverHas",
        ids == ["t-1", "t-2", "t-3"] && (options?["startIndex"] as? NSNumber)?.intValue == 1 && last?["accessToken"] as? String == "tok-123"
      )
    }

    // The account changed while a PlayNow was on its way: the channel refusing it gives the receiver's queue
    // back under the account now in use, not the one the load replaced.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["t-1", "t-2"].map { ReceiverItem(id: $0, type: "Audio") })) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-1"])), position: 0)
      bench.port.holdResults = true
      bench.port.sendError = "receiver busy"
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "x-1")])) { _ in }
      engine.useServer(ReceiverServer(
        serverAddress: server.serverAddress, accessToken: "tok-new", userId: server.userId,
        receiverName: server.receiverName, maxBitrate: server.maxBitrate
      ))
      bench.port.holdResults = false
      bench.port.releaseResults()
      bench.port.sendError = nil
      engine.reloadCurrentItem()
      let last = bench.sentMessages().last
      let options = last?["options"] as? [String: Any]
      let ids = (options?["items"] as? [[String: Any]])?.compactMap { $0["Id"] as? String }
      check(
        "aRefusedLoadKeepsTheServerSetWhileItWasOnItsWay",
        ids == ["t-1", "t-2"] && last?["accessToken"] as? String == "tok-new"
      )
    }

    // The receiver does not say which copy of an item queued twice it plays: the engine follows the
    // copy it cast and where the queue went, where a reload used to go from the first copy.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let queue = ["A", "B", "A", "C"].map { ReceiverItem(id: $0, type: "Audio") }
      engine.load(server: server, request: ReceiverPlayRequest(items: queue, startIndex: 2)) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "A"])), position: 0)
      engine.reloadCurrentItem()
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      check("aReloadOfAnItemQueuedTwiceGoesOnFromTheCopyThatPlays", (options?["startIndex"] as? NSNumber)?.intValue == 2)
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      let queue = ["A", "B", "A", "C"].map { ReceiverItem(id: $0, type: "Audio") }
      engine.load(server: server, request: ReceiverPlayRequest(items: queue)) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "A", "playSessionId": "ps-1"])), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "B", "playSessionId": "ps-2"])), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "A", "playSessionId": "ps-3"])), position: 0)
      engine.reloadCurrentItem()
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      check("aQueueThatPlaysOnFollowsTheCopyOfAnItemQueuedTwice", (options?["startIndex"] as? NSNumber)?.intValue == 2)
    }

    // A lone episode sent with its type is unfolded by the receiver into the rest of the series (proof of 12/11):
    // the reload of one sent without it must not add one.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let lone = ReceiverPlayRequest(items: [ReceiverItem(id: "e1", name: "Pilot", mediaType: "Video")])
      engine.load(server: server, request: lone) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "e1"]), hasTextTracks: false), position: 0)
      engine.setSubtitleTrack(3)
      let items = (bench.sentMessages().last?["options"] as? [String: Any])?["items"] as? [[String: Any]] ?? []
      check("aReloadOfASingleUntypedEpisodeStaysUntyped", items.count == 1 && items[0]["Type"] == nil)
    }

    // The bounded list is the whole of what the TV plays: a reload for a track mid-list sends what is left of it.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let list = ["e1", "e2", "e3"].map { ReceiverItem(id: $0, type: "Episode", mediaType: "Video") }
      engine.load(server: server, request: ReceiverPlayRequest(items: list)) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "e1", "playSessionId": "ps-1"]), hasTextTracks: false), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "e2", "playSessionId": "ps-2"]), hasTextTracks: false), position: 0)
      engine.setSubtitleTrack(3)
      let options = bench.sentMessages().last?["options"] as? [String: Any] ?? [:]
      let ids = (options["items"] as? [[String: Any]] ?? []).compactMap { $0["Id"] as? String }
      let start = (options["startIndex"] as? NSNumber)?.intValue ?? 0
      check("aTrackChangeKeepsTheRestOfTheList", Array(ids.dropFirst(start)) == ["e2", "e3"])
    }

    // A Cast message holds 64 KB: a long list (a disabled still watching preset) goes in a PlayNow of the first
    // window, the rest by PlayLast once the receiver took it, a window at a time.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let ids = (0..<250).map { "e\($0)" }
      var results: [String] = []
      let list = ReceiverPlayRequest(items: ids.map { ReceiverItem(id: $0, type: "Episode", mediaType: "Video") })
      engine.load(server: server, request: list) { results.append("\($0)") }
      let playNow = bench.sentMessages()
      let first = (playNow.first?["options"] as? [String: Any])?["items"] as? [[String: Any]] ?? []
      let firstIds = first.compactMap { $0["Id"] as? String }
      bench.media.report(snapshot(customData: ours(["itemId": "e0", "playSessionId": "ps-1"])), position: 0)
      let appended = bench.sentMessages().dropFirst()
      let windows = appended.map { message in
        ((message["options"] as? [String: Any])?["items"] as? [[String: Any]] ?? []).compactMap { $0["Id"] as? String }
      }
      check(
        "aLongListGoesOutInWindowsOfOneHundred",
        playNow.count == 1 && firstIds == Array(ids.prefix(CastEngineConstants.maxQueueItems))
          && results == ["\(CastLoadResult.settled(.loaded))"]
          && appended.map { $0["command"] as? String } == ["PlayLast", "PlayLast"]
          && windows == [Array(ids[100..<200]), Array(ids[200..<250])]
          && engine.queueItemIds == ids
      )
    }

    // The windows each PlayLast carried, in the order sent.
    func playLastWindows(_ bench: Bench) -> [[String]] {
      bench.sentMessages().filter { $0["command"] as? String == "PlayLast" }.map { message in
        ((message["options"] as? [String: Any])?["items"] as? [[String: Any]] ?? []).compactMap { $0["Id"] as? String }
      }
    }
    let longList = (0..<150).map { ReceiverItem(id: "e\($0)", type: "Episode", mediaType: "Video") }
    let longIds = longList.compactMap(\.id)

    // After an item that failed on the TV, one the receiver never answers shows where it was sent, not where the failed
    // one stopped (the bench, 09/12: an episode sent at 0:00 showed the 1:59 of the one before), nor its duration.
    do {
      let bench = Bench()
      let engine = bench.playing(119)
      bench.media.report(snapshot(playerState: "idle", idleReason: "error"), position: 119)
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")], startPositionTicks: 300_000_000)) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      check(
        "anItemSentAfterAFailedOneShowsWhereItWasSent",
        close(engine.getCurrentPosition(), 30) && engine.getDuration() == 0
          && bench.delegate.positions.last.map { close($0, 30) } == true
      )
    }

    // While the TV still plays the item before, the one sent shows where it was sent until a status of its own.
    do {
      let bench = Bench()
      let engine = bench.playing(119)
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")], startPositionTicks: 300_000_000)) { _ in }
      bench.media.approximatePosition = 121
      bench.clock.advance(CastEngineConstants.progressIntervalMs)
      check("anItemSentWhileAnotherPlaysShowsWhereItWasSent", close(engine.getCurrentPosition(), 30))
    }

    // Past the wait, with still no status of its own, the progress of the item before does not move it either (the
    // bench, 09/12: a send to a session that stopped answering failed showing 5:00, the end of the item before).
    do {
      let bench = Bench()
      let engine = bench.playing(119)
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")], startPositionTicks: 300_000_000)) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      bench.media.approximatePosition = 300
      bench.clock.advance(CastEngineConstants.progressIntervalMs)
      check(
        "anItemSentThatTimedOutWhileAnotherPlaysStaysWhereItWasSent",
        close(engine.getCurrentPosition(), 30) && bench.delegate.positions.last.map { close($0, 30) } == true
      )
    }

    // A send the TV did not take shows where it was sent, under its own title: where the item before plays on is not
    // shown there. The first command acts on that item, so it starts from where the TV really is (review of #2648).
    let sentAt30 = ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")], startPositionTicks: 300_000_000)
    /// A send the channel refuses, over what the TV has.
    func refuseASend(_ bench: Bench, _ engine: CastEngine, _ request: ReceiverPlayRequest) {
      bench.port.sendError = "down"
      engine.load(server: server, request: request) { _ in }
      bench.port.sendError = nil
    }
    /// Our item playing at 119 s, a send the channel refused over it, then the TV on at 125 s.
    func playingUnderARefusedSend(_ bench: Bench) -> CastEngine {
      let engine = bench.playing(119)
      refuseASend(bench, engine, sentAt30)
      bench.media.approximatePosition = 125
      bench.clock.advance(CastEngineConstants.progressIntervalMs)
      return engine
    }
    func lastStartTicks(_ bench: Bench) -> Int64? {
      ((bench.sentMessages().last?["options"] as? [String: Any])?["startPositionTicks"] as? NSNumber)?.int64Value
    }

    do {
      let bench = Bench()
      let engine = playingUnderARefusedSend(bench)
      check(
        "aRefusedSendNeverShowsWhereTheItemBeforePlays",
        close(engine.getCurrentPosition(), 30) && engine.getDuration() == 0
          && bench.delegate.positions.last.map { close($0, 30) } == true
      )
    }

    do {
      let bench = Bench()
      let engine = playingUnderARefusedSend(bench)
      engine.reloadCurrentItem(server: server)
      check(
        "aReloadAfterARefusedSendStartsWhereTheTvPlays",
        lastStartTicks(bench) == 1_250_000_000 && close(engine.getCurrentPosition(), 125) && engine.getDuration() == 6000
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing(119)
      engine.load(server: server, request: sentAt30) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      bench.media.approximatePosition = 150
      bench.clock.advance(CastEngineConstants.progressIntervalMs)
      engine.setAudioTrack(2)
      check("anAudioChangeAfterASendThatTimedOutHoldsWhereTheTvPlays", close(engine.getCurrentPosition(), 150))
    }

    do {
      let bench = Bench()
      let engine = playingUnderARefusedSend(bench)
      engine.seekBy(offset: 10)
      engine.seekBy(offset: 9_000)
      check("aSkipOfSecondsAfterARefusedSendStartsWhereTheTvPlays", bench.media.seeks == [135, 6000])
    }

    do {
      let bench = Bench()
      let engine = bench.playing(119)
      refuseASend(bench, engine, ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")]))
      engine.skipToPrevious()
      check("previousAfterARefusedSendGoesBackToTheStartOfWhatTheTvPlays", bench.media.seeks == [0])
    }

    do {
      let bench = Bench()
      let engine = bench.playing(119)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled"), position: 0)
      refuseASend(bench, engine, sentAt30)
      engine.play()
      check("playAfterARefusedSendTakesAStoppedItemWhereItStopped", lastStartTicks(bench) == 1_190_000_000)
    }

    do {
      let bench = Bench()
      let engine = bench.playing(119)
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished"), position: 0)
      bench.clock.advance(CastEngineConstants.nextItemWaitMs)
      refuseASend(bench, engine, sentAt30)
      engine.play()
      check("playAfterARefusedSendTakesAnEndedItemFromItsStart", lastStartTicks(bench) == 0)
    }

    // A place asked on the screen meanwhile (a skip button, the bar, a chapter, an intro skipped) is one of the item
    // sent: it moved the item the TV plays there. The start is the one place both have.

    /// Our item playing at 119 s, a send over it the receiver never answered, then the TV on at 125 s.
    func playingUnderASendThatTimedOut(_ bench: Bench) -> CastEngine {
      let engine = bench.playing(119)
      engine.load(server: server, request: sentAt30) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      bench.media.approximatePosition = 125
      bench.clock.advance(CastEngineConstants.progressIntervalMs)
      return engine
    }
    func seeksOnlyWhatTheTvPlays(_ bench: Bench, _ engine: CastEngine) -> Bool {
      let before = bench.delegate.positions.count
      engine.seekTo(position: 60)
      let refused = bench.media.seeks.isEmpty && bench.delegate.positions.count == before + 1
        && bench.delegate.positions.last.map { close($0, 30) } == true
      engine.seekBy(offset: 10)
      engine.seekTo(position: 0)
      let ofTheTv = bench.media.seeks == [135, 0]
      bench.media.report(snapshot(), position: 1)
      engine.seekTo(position: 60)
      return refused && ofTheTv && bench.media.seeks == [135, 0, 60]
    }

    do {
      let bench = Bench()
      check("aPlaceAskedAfterASendThatTimedOutLeavesTheTvWhereItIs", seeksOnlyWhatTheTvPlays(bench, playingUnderASendThatTimedOut(bench)))
    }

    do {
      let bench = Bench()
      check("aPlaceAskedAfterARefusedSendLeavesTheTvWhereItIs", seeksOnlyWhatTheTvPlays(bench, playingUnderARefusedSend(bench)))
    }

    // An item queued while the first window loads goes after the list, as the receiver plays them.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      engine.enqueue(itemIds: ["x-1"])
      bench.media.report(snapshot(customData: ours(["itemId": "e0", "playSessionId": "ps-1"])), position: 0)
      check(
        "anItemQueuedWhileALongListLoadsGoesAfterTheList",
        playLastWindows(bench) == [Array(longIds[100...]), ["x-1"]] && engine.queueItemIds == longIds + ["x-1"]
      )
    }

    // A receiver slower than the wait still plays the list: the rest goes once it reports the load's item.
    do {
      let bench = Bench()
      let engine = bench.engine()
      var results: [String] = []
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { results.append("\($0)") }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      let timedOut = results == ["\(CastLoadResult.settled(.timedOut))"] && playLastWindows(bench).isEmpty
      bench.media.report(snapshot(customData: ours(["itemId": "e0", "playSessionId": "ps-1"])), position: 0)
      check(
        "aLongListTheReceiverTakesPastTheWaitStillGetsItsRest",
        timedOut && playLastWindows(bench) == [Array(longIds[100...])] && engine.queueItemIds == longIds
      )
    }

    // Another send the channel refuses leaves that list where it was, still waiting for the receiver to take it: its
    // rest and what was queued after it were held for good.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      engine.enqueue(itemIds: ["x-1"])
      refuseASend(bench, engine, sentAt30)
      let waiting = playLastWindows(bench).isEmpty
      bench.media.report(snapshot(customData: ours(["itemId": "e0", "playSessionId": "ps-1"])), position: 0)
      check(
        "aRefusedSendLeavesALateLongListItsRest",
        waiting && playLastWindows(bench) == [Array(longIds[100...]), ["x-1"]] && engine.queueItemIds == longIds + ["x-1"]
      )
    }

    // The receiver can take the list while that other send is still on its way: the rest goes once it is refused.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      bench.port.holdResults = true
      refuseASend(bench, engine, sentAt30)
      bench.media.report(snapshot(customData: ours(["itemId": "e0", "playSessionId": "ps-1"])), position: 0)
      let waiting = playLastWindows(bench).isEmpty
      bench.port.holdResults = false
      bench.port.releaseResults()
      check(
        "aLongListTakenUnderASendThenRefusedGetsItsRest",
        waiting && playLastWindows(bench) == [Array(longIds[100...])] && engine.queueItemIds == longIds
      )
    }

    // Taken, the other send replaced that list: its rest goes nowhere, even if the receiver reports it late.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      engine.load(server: server, request: sentAt30) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "e0", "playSessionId": "ps-1"])), position: 0)
      check(
        "aLateLongListReplacedByAnotherSendGetsNoRest",
        playLastWindows(bench).isEmpty && engine.queueItemIds == ["item-2"]
      )
    }

    /// A long list the channel took, replaced before the receiver said anything by a send the channel refused.
    func longListUnderARefusedSend(_ bench: Bench) -> CastEngine {
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      refuseASend(bench, engine, sentAt30)
      return engine
    }
    func reportTheLongList(_ bench: Bench) {
      bench.media.report(snapshot(customData: ours(["itemId": "e0", "playSessionId": "ps-1"])), position: 0)
    }
    let longListRest = Array(longIds[100...])
    let connectionError = #"{"type":"connectionerror","message":"Request failed"}"#

    // Replaced before it settled, the list lost its rest to a send the channel then refused: the TV played the first
    // window alone (review of #2648). The rest goes once, ahead of what was queued since.
    do {
      let bench = Bench()
      let engine = longListUnderARefusedSend(bench)
      engine.enqueue(itemIds: ["x-1"])
      let waiting = playLastWindows(bench).isEmpty
      reportTheLongList(bench)
      reportTheLongList(bench)
      check(
        "aLongListReplacedByARefusedSendGetsItsRest",
        waiting && playLastWindows(bench) == [longListRest, ["x-1"]] && engine.queueItemIds == longIds + ["x-1"]
      )
    }

    // The receiver can take the list while the send that replaced it is still on its way.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      bench.port.holdResults = true
      refuseASend(bench, engine, sentAt30)
      reportTheLongList(bench)
      let waiting = playLastWindows(bench).isEmpty
      bench.port.holdResults = false
      bench.port.releaseResults()
      check(
        "aLongListTakenUnderTheSendThatReplacedItGetsItsRestOnceRefused",
        waiting && playLastWindows(bench) == [longListRest] && engine.queueItemIds == longIds
      )
    }

    // Taken, the send that replaced it leaves the list no rest, and what is queued since goes on.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      engine.load(server: server, request: sentAt30) { _ in }
      reportTheLongList(bench)
      engine.enqueue(itemIds: ["x-1"])
      check(
        "aLongListReplacedByASendTheTvTookGetsNoRest",
        playLastWindows(bench) == [["x-1"]] && engine.queueItemIds == ["item-2", "x-1"]
      )
    }

    // The receiver refusing the list after that plays none of it: its rest holds nothing any more.
    do {
      let bench = Bench()
      let engine = longListUnderARefusedSend(bench)
      engine.enqueue(itemIds: ["x-1"])
      bench.port.deliver(connectionError)
      check("aLongListTheReceiverRefusesUnderARefusedSendSendsNoRest", playLastWindows(bench) == [["x-1"]])
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      engine.enqueue(itemIds: ["x-1"])
      bench.port.deliver(connectionError)
      check("aLateLongListTheReceiverRefusesSendsNoRest", playLastWindows(bench) == [["x-1"]])
    }

    // Never reported, the list holds what is queued after it, as one that timed out does, until the next send.
    do {
      let bench = Bench()
      let engine = longListUnderARefusedSend(bench)
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      engine.enqueue(itemIds: ["x-1"])
      let waiting = playLastWindows(bench).isEmpty
      engine.load(server: server, request: sentAt30) { _ in }
      engine.enqueue(itemIds: ["x-2"])
      check(
        "aLongListNeverReportedUnderARefusedSendHoldsTheQueueUntilTheNextSend",
        waiting && playLastWindows(bench) == [["x-2"]]
      )
    }

    do {
      let bench = Bench()
      let engine = longListUnderARefusedSend(bench)
      engine.shutdown()
      bench.source.current = FakeSession(sessionId: "session-2", media: bench.media)
      let other = FakeChannelPort(sessionId: "session-2")
      bench.hub.attach(other)
      try? engine.start()
      reportTheLongList(bench)
      engine.enqueue(itemIds: ["x-1"])
      check(
        "aLongListUnderARefusedSendLeavesNothingToTheNextSession",
        playLastWindows(bench).isEmpty && commandsSent(on: other) == ["PlayLast"]
      )
    }

    // The item before played again alone, for a track or a quality: the receiver's queue is that item, the list sent
    // over it is gone, and its rest held what was queued next until another send.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      engine.reloadCurrentItem()
      engine.enqueue(itemIds: ["x-1"])
      check("theItemBeforePlayedAgainLeavesALateLongListNoRest", playLastWindows(bench) == [["x-1"]])
    }

    // The channel can hand that replay's result over after a newer send, itself refused.
    do {
      let bench = Bench()
      let engine = bench.playing()
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { _ in }
      bench.clock.advance(CastEngineConstants.loadTimeoutMs)
      bench.port.holdResults = true
      engine.reloadCurrentItem()
      refuseASend(bench, engine, sentAt30)
      bench.port.holdResults = false
      bench.port.releaseResults()
      engine.enqueue(itemIds: ["x-1"])
      check("aReplayTakenUnderARefusedSendLeavesALateLongListNoRest", playLastWindows(bench) == [["x-1"]])
    }

    // A list the receiver refused plays nothing: its rest goes nowhere, and what is queued after it goes on.
    do {
      let bench = Bench()
      let engine = bench.engine()
      var results: [String] = []
      engine.load(server: server, request: ReceiverPlayRequest(items: longList)) { results.append("\($0)") }
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      let failed = results.count == 1 && results[0].contains("failed")
      engine.enqueue(itemIds: ["x-1"])
      check("aLongListTheReceiverRefusesSendsNoRest", failed && playLastWindows(bench) == [["x-1"]])
    }

    // A send result that comes back after a newer load (Android's Play Services hands it over later)
    // added a PlayLast's items to the new queue, which a reload then cast again.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "t-1")])) { _ in }
      bench.port.holdResults = true
      engine.enqueue(itemIds: ["t-4"])
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      bench.port.holdResults = false
      bench.port.releaseResults()
      bench.media.report(snapshot(customData: ours(["itemId": "b-1", "playSessionId": "ps-2"])), position: 0)
      engine.reloadCurrentItem()
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      let ids = (options?["items"] as? [[String: Any]])?.compactMap { $0["Id"] as? String }
      check("aPlayLastAnsweredAfterANewLoadStaysOutOfIt", ids == ["b-1"])
    }

    // A host that stops the engine and starts it again, a new chrome with a new delegate, never heard the
    // state the receiver was in: the dedupe kept what the old delegate had been told.
    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "paused"))
      engine.shutdown()
      let next = RecordingDelegate()
      engine.delegate = next
      try? engine.start()
      bench.media.report(snapshot(playerState: "paused"))
      check("aStartAfterAStopReportsTheStateToTheNewDelegate", next.pauses == [true] && next.loadings == [false])
    }

    // A destroyed item keeps no timer: its end wait reported an end fifteen seconds later.
    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished"))
      engine.destroy()
      bench.clock.advance(15_000)
      check("aDestroyedItemNeverReachesItsEnd", bench.delegate.ended == 0)
    }

    // The hub, still on a session the SDK replaced, announces its ready inside the engine's subscribe:
    // the binding was lost there, yet the engine went on to listen to the media and to start.
    do {
      let bench = Bench()
      bench.hub.attach(FakeChannelPort(sessionId: "session-2"))
      let binding = RecordingBinding()
      let engine = CastEngine(server: server, sessions: bench.source, hub: bench.hub, deliver: bench.clock.deliver)
      engine.delegate = bench.delegate
      engine.bindingListener = binding
      var thrown = false
      do { try engine.start() } catch { thrown = true }
      check(
        "aBindingLostWhileSubscribingNeitherListensNorStarts",
        thrown && binding.lost == ["session-1 The Cast session was replaced"] && bench.media.listener == nil
      )
    }

    // A reload over one the receiver has not answered: when the newer one failed, the track the older
    // one chose stayed in the getters, though the receiver never played it.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, hasTextTracks: false)
      engine.setSubtitleTrack(5)
      engine.setAudioTrack(2)
      bench.port.deliver(#"{"type":"connectionerror","message":"Request failed"}"#)
      check("aReloadOverAnUnansweredOneUndoesBothWhenItFails", subtitle(engine) == 3 && audio(engine) == 1)
    }

    // An item the receiver never plays (a PlaybackInfo error, a TV that cannot reach the server) left
    // the probe armed, its engine bound, until the session ended: every later arming said so.
    do {
      let bench = Bench()
      bench.hub.attach(bench.port)
      let probe = CastEngineProbe(
        hub: bench.hub,
        makeEngine: { [unowned bench] in
          CastEngine(server: $0, sessions: bench.source, hub: bench.hub, deliver: bench.clock.deliver, log: { bench.logs.append($0) })
        },
        deliver: bench.clock.deliver,
        log: { [unowned bench] in bench.logs.append($0) }
      )
      let playNow = json((try? ReceiverProtocol.playNow(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-1")]))) ?? [:])
      var active = true
      withExtendedLifetime(probe) {
        probe.arm()
        bench.hub.send(namespace: ReceiverProtocol.namespace, text: playNow) { _ in }
        bench.clock.advance(0)
        bench.clock.advance(CastEngineConstants.loadTimeoutMs + 5_000)
        active = probe.isActive
      }
      check(
        "anItemThatNeverPlaysDisarmsTheProbe",
        !active && bench.media.listener == nil && bench.logs.contains("item never played")
      )
    }

    // A status of the item the TV played before can still come after a load went out: the engine's place
    // in the queue is the load's start until the load settles, or a copy queued twice is lost.
    do {
      let bench = Bench()
      let engine = bench.playing()
      let queue = ["A", "B", "A", "C"].map { ReceiverItem(id: $0, type: "Audio") }
      engine.load(server: server, request: ReceiverPlayRequest(items: queue, startIndex: 2)) { _ in }
      bench.media.report(snapshot(), position: 43.5)
      bench.media.report(snapshot(customData: ours(["itemId": "A", "playSessionId": "ps-2"])), position: 0)
      engine.reloadCurrentItem()
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      check("aStatusOfThePreviousItemKeepsTheLoadsPlaceInTheQueue", (options?["startIndex"] as? NSNumber)?.intValue == 2)
    }

    // A SetVolume the channel did not take reclaimed nothing, and the engine stayed deaf to the bus
    // until its next command: the next status of the play session it left tries again.
    do {
      let bench = Bench()
      _ = bench.engine().loadRecorded()
      bench.media.report(snapshot(), position: 0)
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      port2.sendError = "receiver busy"
      bench.media.report(snapshot(), position: 1)
      port2.sendError = nil
      bench.media.report(snapshot(), position: 2)
      check("aBusReclaimTheChannelRefusedIsTriedAgain", commandsSent(on: port2) == ["SetVolume", "SetVolume"])
    }

    // Another sender cast the same item while this engine was away, under its own play session: an item
    // of the queue proved nothing, and the SetVolume gave that playback this engine's server and token.
    do {
      let bench = Bench()
      _ = bench.engine().loadRecorded()
      bench.media.report(snapshot(), position: 0)
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-9"])), position: 0)
      check("aResumeOntoItsItemUnderAnotherPlaySessionReclaimsNothing", port2.sent.isEmpty)
    }

    do {
      let bench = Bench()
      _ = bench.engine().loadRecorded()
      bench.media.report(snapshot(), position: 0)
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      bench.media.report(snapshot(), position: 1)
      check("aResumeOntoThePlaybackItLeftReclaimsTheBus", commandsSent(on: port2) == ["SetVolume"])
    }

    // A load to another server is under way: the engine's envelope is already that server's, and a reclaim
    // for the playback it left gave the receiver that server and token before the PlayNow went out, or
    // for good when it did not.
    do {
      let bench = Bench()
      let engine = bench.engine()
      _ = engine.loadRecorded()
      bench.media.report(snapshot(), position: 0)
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      port2.holdResults = true
      let other = ReceiverServer(
        serverAddress: "https://other.example.test", accessToken: "tok-other", userId: "user-1",
        receiverName: "Living Room TV", maxBitrate: 8_000_000
      )
      engine.load(server: other, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      bench.media.report(snapshot(), position: 1)
      check("aLoadOnItsWayHoldsTheBusReclaimBack", commandsSent(on: port2) == ["PlayNow"])
    }

    // Nor is the TV's last play session: another sender's, seen before the channel came back, got the
    // reclaim and this engine's envelope.
    do {
      let bench = Bench()
      _ = bench.engine().loadRecorded()
      bench.media.report(snapshot(), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "item-9", "playSessionId": "ps-9"])), position: 0)
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      bench.media.report(snapshot(customData: ours(["itemId": "item-9", "playSessionId": "ps-9"])), position: 1)
      check("aResumeOntoAnotherSendersPlaybackSeenBeforeItReclaimsNothing", port2.sent.isEmpty)
    }

    // What the receiver went on to through the queue this engine cast is this engine's playback too.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let album = ReceiverPlayRequest(items: ["t-1", "t-2"].map { ReceiverItem(id: $0, type: "Audio") })
      engine.load(server: server, request: album) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-1"])), position: 0)
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished", customData: ours(["itemId": "t-1", "playSessionId": "ps-1"])), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "t-2", "playSessionId": "ps-2"])), position: 0)
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      bench.media.report(snapshot(customData: ours(["itemId": "t-2", "playSessionId": "ps-2"])), position: 1)
      check("aResumeOntoTheItemItsQueueWentOnToReclaimsTheBus", commandsSent(on: port2) == ["SetVolume"])
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      _ = engine.loadRecorded()
      bench.media.report(snapshot(), position: 0)
      engine.setAudioTrack(2)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "audioStreamIndex": 2])), position: 0)
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "audioStreamIndex": 2])), position: 1)
      check("aResumeOntoThePlaySessionItsReloadSettledOnReclaimsTheBus", commandsSent(on: port2) == ["SetVolume"])
    }

    // destroy() dropped a reload the receiver had not answered without saying the loading was over: the
    // host kept its spinner until a later status.
    do {
      let bench = Bench()
      let engine = bench.playing()
      var results: [String] = []
      engine.reloadCurrentItem(server: server, subtitleStreamIndex: 9) { results.append(describe($0)) }
      let loadingDuringReload = bench.delegate.loadings.last == true
      engine.destroy()
      check("destroySupersedesTheReload", results == ["settled superseded"])
      check("destroyEndsTheLoadingOfAReloadItDrops", loadingDuringReload && bench.delegate.loadings.last == false)
    }

    // An item queued twice in a row: when the first copy ended the receiver went on to the second, the
    // engine stayed on the first, and a reload played the first copy again from the second's place.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let queue = ["A", "A", "B"].map { ReceiverItem(id: $0, type: "Audio") }
      engine.load(server: server, request: ReceiverPlayRequest(items: queue)) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "A", "playSessionId": "ps-1"])), position: 0)
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished", customData: ours(["itemId": "A", "playSessionId": "ps-1"])), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "A", "playSessionId": "ps-2"])), position: 0)
      engine.reloadCurrentItem()
      let options = bench.sentMessages().last?["options"] as? [String: Any]
      check("theQueueGoingOnToTheNextCopyOfAnItemFollowsIt", (options?["startIndex"] as? NSNumber)?.intValue == 1)
    }

    // The windows of a long enqueue went out at once and joined the queue as their results came back,
    // while the receiver queued them in the order sent; a window refused left a gap the next one filled.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.port.holdResults = true
      engine.enqueue(itemIds: (1...150).map { "t-\($0)" })
      let first = commandsSent(on: bench.port).filter { $0 == "PlayLast" }.count
      bench.port.releaseResults()
      let second = commandsSent(on: bench.port).filter { $0 == "PlayLast" }.count
      check("aLongEnqueueSendsItsNextWindowOnceTheChannelTookTheLast", first == 1 && second == 2)
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.port.sendError = "receiver busy"
      engine.enqueue(itemIds: (1...150).map { "t-\($0)" })
      check(
        "aWindowTheChannelRefusedEndsTheEnqueue",
        commandsSent(on: bench.port).filter { $0 == "PlayLast" }.count == 1 && bench.delegate.errors == ["receiver busy"]
      )
    }

    // A load replaces the receiver's queue: the windows left would join the new one.
    do {
      let bench = Bench()
      let engine = bench.engine()
      bench.port.holdResults = true
      engine.enqueue(itemIds: (1...150).map { "t-\($0)" })
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      bench.port.releaseResults()
      check("aLoadBetweenTwoWindowsKeepsTheRestOutOfTheNewQueue", commandsSent(on: bench.port).filter { $0 == "PlayLast" }.count == 1)
    }

    // A status the SDK hands over inside the engine's start: the script started there, and the wait for
    // an item that never plays, set after the start, took the place of the run's end.
    do {
      let bench = Bench()
      bench.hub.attach(bench.port)
      let probe = CastEngineProbe(
        hub: bench.hub,
        makeEngine: { [unowned bench] in
          CastEngine(server: $0, sessions: bench.source, hub: bench.hub, deliver: bench.clock.deliver, log: { bench.logs.append($0) })
        },
        deliver: bench.clock.deliver,
        log: { [unowned bench] in bench.logs.append($0) }
      )
      let playNow = json((try? ReceiverProtocol.playNow(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-1")]))) ?? [:])
      var active = false
      withExtendedLifetime(probe) {
        probe.arm()
        bench.media.statusOnRequest = snapshot()
        bench.hub.send(namespace: ReceiverProtocol.namespace, text: playNow) { _ in }
        bench.clock.advance(0)
        bench.clock.advance(CastEngineConstants.loadTimeoutMs + 5_000)
        active = probe.isActive
      }
      check("aScriptStartedInsideTheEngineStartRunsToItsEnd", active && !bench.logs.contains("item never played"))
    }

    // Two loads the channel refused in a row: the second went back to the first one's queue, which the
    // receiver never took, and a reload then dropped the queue the receiver plays.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["a-1", "a-2"].map { ReceiverItem(id: $0) })) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "a-1", "playSessionId": "ps-2"])), position: 0)
      bench.port.holdResults = true
      bench.port.sendError = "receiver busy"
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "c-1")])) { _ in }
      bench.port.releaseResults()
      bench.port.holdResults = false
      bench.port.sendError = nil
      engine.reloadCurrentItem()
      check("twoRefusedLoadsLeaveTheQueueTheReceiverTook", itemIds(bench.sentMessages().last) == ["a-1", "a-2"])
    }

    // A handler of the superseded load cast again inside the newer load: that load, no longer the one
    // asked, still went out after it, and the receiver played it instead.
    do {
      let bench = Bench()
      let engine = bench.engine()
      var castAgain = true
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "a-1")])) { _ in
        guard castAgain else { return }
        castAgain = false
        engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "c-1")])) { _ in }
      }
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      check("aLoadSupersededBeforeItsSendNeverGoesOut", bench.sentMessages().map { itemIds($0) } == [["a-1"], ["c-1"]])
    }

    // A status the media channel cannot read says nothing of the text tracks: the subtitle goes by a
    // reload, as for an item without any, never by a command the receiver would answer with nothing.
    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.status = nil
      engine.setSubtitleTrack(3)
      check("aSubtitleChangeWithNoStatusToReadReloads", commandsSent(on: bench.port) == ["PlayNow"])
    }

    // An enqueue still sending its windows when the engine let go of the session: the rest went on to
    // the receiver, or to the next one the engine bound to.
    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.port.holdResults = true
      engine.enqueue(itemIds: (1...150).map { "t-\($0)" })
      engine.shutdown()
      bench.port.releaseResults()
      check("anEnqueueStopsOnceTheEngineStops", commandsSent(on: bench.port).filter { $0 == "PlayLast" }.count == 1)
    }

    // A replay sends the window that fits one message, which becomes the receiver's whole queue: the
    // items after it go again a window at a time, or the receiver stopped short of them.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let last = CastEngineConstants.maxQueueItems + 1
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "t-1")])) { _ in }
      engine.enqueue(itemIds: (2...last).map { "t-\($0)" })
      bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-2"])), position: 0)
      let before = bench.port.sent.count
      engine.reloadCurrentItem()
      let replay = Array(bench.sentMessages().dropFirst(before))
      check(
        "aReplayOfALongQueueSendsItsTailAgain",
        replay.map { $0["command"] as? String } == ["PlayNow", "PlayLast"]
          && itemIds(replay.first).count == CastEngineConstants.maxQueueItems && itemIds(replay.last) == ["t-\(last)"]
      )
    }

    // A stopped item played again: the channel refused the PlayNow, and the position went to the 0 the
    // SDK reports for a stopped stream, so the next Play started the item over.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled"), position: 0)
      bench.port.sendError = "receiver busy"
      engine.play()
      check("aRefusedReplayOfAStoppedItemKeepsItsPosition", close(engine.getCurrentPosition(), 42.5))
    }

    // A connectionerror with no playbackerror after it, then the playbackerror of another failure: that
    // one is no follow-up and reports.
    do {
      let bench = Bench()
      _ = bench.playing()
      bench.port.deliver("{\"type\":\"connectionerror\",\"message\":\"Request failed\"}")
      bench.port.deliver("{\"type\":\"playbackerror\",\"message\":\"NotAllowed\"}")
      check("aPlaybackErrorAfterALoneConnectionErrorReports", bench.delegate.errors == ["playback_info_failed", "playback_failed"])
    }

    // An end whose status carries no media still ends this engine's playback: the next item of its queue
    // is its own, and a resume onto it reclaims the bus.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let album = ReceiverPlayRequest(items: ["t-1", "t-2"].map { ReceiverItem(id: $0, type: "Audio") })
      engine.load(server: server, request: album) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-1"])), position: 0)
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished", customData: nil, hasMedia: false), position: 0)
      bench.media.report(snapshot(customData: ours(["itemId": "t-2", "playSessionId": "ps-2"])), position: 0)
      bench.hub.suspend()
      let port2 = FakeChannelPort()
      bench.hub.attach(port2)
      bench.media.report(snapshot(customData: ours(["itemId": "t-2", "playSessionId": "ps-2"])), position: 1)
      check("aResumeOntoTheItemItsQueueWentOnToAfterAnEndWithoutMediaReclaimsTheBus", commandsSent(on: port2) == ["SetVolume"])
    }

    // A start offset past what ticks hold: the replay position did not fit an Int64, and converting it
    // trapped before the PlayNow or its error. Refused, the subtitle goes back to what plays.
    do {
      let bench = Bench()
      let engine = bench.playing(1, ["canClientSeek": false, "startPositionTicks": Int64.max], hasTextTracks: false)
      engine.setSubtitleTrack(5)
      check(
        "aReplayPositionTicksCannotHoldIsRefused",
        bench.port.sent.isEmpty && subtitle(engine) == 3 && bench.delegate.errors == [CastEngine.positionError]
      )
    }

    // A load refused at once over an older one still on its way, then that one refused: the second
    // refusal found no newer load to hand its queue to, and the engine kept a queue the receiver never
    // took, the replay then casting the item alone.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["a-1", "a-2"].map { ReceiverItem(id: $0) })) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "a-1", "playSessionId": "ps-2"])), position: 0)
      bench.port.sendError = "down"
      bench.port.holdResults = true
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      bench.port.holdResults = false
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "c-1")])) { _ in }
      bench.port.releaseResults()
      bench.port.sendError = nil
      engine.reloadCurrentItem()
      check("twoLoadsRefusedNewestFirstLeaveTheQueueTheReceiverTook", itemIds(bench.sentMessages().last) == ["a-1", "a-2"])
    }

    // The superseded load's handler cast again inside the newer load, and the channel refused that one
    // at once: the newer load then showed loading for a load that never went out.
    do {
      let bench = Bench()
      let engine = bench.engine()
      var castAgain = true
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "a-1")])) { _ in
        guard castAgain else { return }
        castAgain = false
        bench.port.sendError = "down"
        engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "c-1")])) { _ in }
      }
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      check("aLoadCastFromTheSupersededOnesHandlerAndRefusedLeavesNoLoading", bench.delegate.loadings.last == false)
    }

    // Two replays of a long queue in a row: the first one's tail went on beside the second one's, and
    // the receiver queued items twice or never got some.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let ids = (1...(2 * CastEngineConstants.maxQueueItems + 1)).map { "t-\($0)" }
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: ids[0])])) { _ in }
      engine.enqueue(itemIds: Array(ids.dropFirst()))
      bench.media.report(snapshot(customData: ours(["itemId": ids[0], "playSessionId": "ps-2"])), position: 0)
      bench.port.holdResults = true
      engine.reloadCurrentItem()
      bench.port.releaseResults()
      engine.reloadCurrentItem()
      for _ in 0..<4 { bench.port.releaseResults() }
      check("aReplayOverTheTailOfAnotherSendsTheWholeQueueOnce", receiverQueue(bench) == ids)
    }

    // An item enqueued just before a replay: its PlayLast went out before the PlayNow, which dropped it
    // from the receiver, and the engine dropped it too once the PlayNow was taken.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "t-1")])) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-2"])), position: 0)
      bench.port.holdResults = true
      engine.enqueue(itemIds: ["x-1"])
      engine.reloadCurrentItem()
      for _ in 0..<2 { bench.port.releaseResults() }
      bench.port.holdResults = false
      let queued = receiverQueue(bench)
      engine.reloadCurrentItem()
      check(
        "anItemEnqueuedJustBeforeAReplayGoesAgainWithIt",
        queued == ["t-1", "x-1"] && itemIds(bench.sentMessages().last) == ["t-1", "x-1"]
      )
    }

    // A replay the channel refused while an enqueue was on its way: the replay had stopped the enqueue,
    // so the window the receiver took stayed out of the engine's queue and the next one never went.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let enqueued = (1...(CastEngineConstants.maxQueueItems + 1)).map { "x-\($0)" }
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "t-1")])) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-2"])), position: 0)
      bench.port.holdResults = true
      engine.enqueue(itemIds: enqueued)
      let refused: Set<Int> = [bench.port.sent.count]
      bench.port.sendError = "down"
      engine.reloadCurrentItem()
      bench.port.sendError = nil
      bench.port.holdResults = false
      bench.port.releaseResults()
      let queued = receiverQueue(bench, refused: refused)
      engine.reloadCurrentItem()
      check(
        "anEnqueueOnItsWayGoesOnWhenTheReplayIsRefused",
        queued == ["t-1"] + enqueued && receiverQueue(bench, refused: refused) == ["t-1"] + enqueued
      )
    }

    // A replay the receiver took, then a newer one the channel refused: the first one's tail never went,
    // and the receiver stopped after its window.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let ids = (1...(2 * CastEngineConstants.maxQueueItems + 1)).map { "t-\($0)" }
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: ids[0])])) { _ in }
      engine.enqueue(itemIds: Array(ids.dropFirst()))
      bench.media.report(snapshot(customData: ours(["itemId": ids[0], "playSessionId": "ps-2"])), position: 0)
      bench.port.holdResults = true
      engine.reloadCurrentItem()
      let refused: Set<Int> = [bench.port.sent.count]
      bench.port.sendError = "down"
      engine.reloadCurrentItem()
      bench.port.sendError = nil
      bench.port.holdResults = false
      bench.port.releaseResults()
      check("aTakenReplaySendsItsTailWhenTheNewerOneIsRefused", receiverQueue(bench, refused: refused) == ids)
    }

    // A window refused on its way while a replay carried it again: the replay sent it, yet the engine
    // reported the refusal.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "t-1")])) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-2"])), position: 0)
      bench.port.holdResults = true
      bench.port.sendError = "down"
      engine.enqueue(itemIds: ["x-1"])
      let refused: Set<Int> = [bench.port.sent.count - 1]
      bench.port.sendError = nil
      engine.reloadCurrentItem()
      bench.port.holdResults = false
      bench.port.releaseResults()
      check(
        "aWindowRefusedUnderATakenReplayReportsNothing",
        receiverQueue(bench, refused: refused) == ["t-1", "x-1"] && bench.delegate.errors.isEmpty
      )
    }

    // A replay's tail and an enqueue asked while that replay was on its way: a later replay must send the
    // tail first, as the receiver holds them, on both platforms.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let max = CastEngineConstants.maxQueueItems
      let ids = (1...(max + 2)).map { "t-\($0)" }
      let enqueued = (1...(max + 1)).map { "x-\($0)" }
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: ids[0])])) { _ in }
      engine.enqueue(itemIds: Array(ids.dropFirst()))
      bench.media.report(snapshot(customData: ours(["itemId": ids[0], "playSessionId": "ps-2"])), position: 0)
      bench.port.holdResults = true
      engine.reloadCurrentItem()
      engine.enqueue(itemIds: enqueued)
      bench.port.releaseResults()
      engine.reloadCurrentItem()
      bench.port.holdResults = false
      bench.port.releaseResults()
      check("aReplayKeepsATailBeforeAnEnqueueAskedDuringItsReplay", receiverQueue(bench) == ids + enqueued)
    }

    // A window refused under a replay the channel refused too, while a Seek by reload had replaced that
    // replay's reload: neither refusal was reported, and the enqueued item was gone.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "t-1")])) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "t-1", "playSessionId": "ps-2", "canClientSeek": false])), position: 0)
      bench.port.holdResults = true
      bench.port.sendError = "down"
      engine.enqueue(itemIds: ["x-1"])
      engine.reloadCurrentItem()
      bench.port.sendError = nil
      engine.seekTo(position: 10)
      bench.port.holdResults = false
      bench.port.releaseResults()
      check("aWindowRefusedUnderARefusedReplayIsReported", bench.delegate.errors == ["down"])
    }

    // A window refused after a load replaced its queue: the enqueue was for the queue the load dropped.
    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "t-1")])) { _ in }
      bench.port.holdResults = true
      bench.port.sendError = "down"
      engine.enqueue(itemIds: ["x-1"])
      bench.port.sendError = nil
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      bench.port.holdResults = false
      bench.port.releaseResults()
      check("aWindowRefusedAfterALoadReportsNothing", bench.delegate.errors.isEmpty)
    }

    // An enqueue on its way when a load the channel refused went out: the receiver kept its queue, yet the load
    // had ended the enqueue, so the window it took stayed out of the engine's queue and the next one never went.
    do {
      let bench = Bench()
      let engine = playingOne(bench)
      let enqueued = (1...longQueue).map { "x-\($0)" }
      bench.port.holdResults = true
      engine.enqueue(itemIds: enqueued)
      let refused = refuseALoad(bench, engine)
      let queued = receiverQueue(bench, refused: refused)
      engine.reloadCurrentItem()
      check(
        "anEnqueueOnItsWayGoesOnWhenALoadIsRefused",
        queued == ["t-1"] + enqueued && receiverQueue(bench, refused: refused) == ["t-1"] + enqueued
      )
    }

    // The same with a replay's tail: the receiver took the replay, then its first tail window, and the
    // load refused meanwhile had ended the tail, so the second window never went.
    do {
      let bench = Bench()
      let all = (1...longQueue).map { "t-\($0)" }
      let engine = playingOne(bench, Array(all.dropFirst()))
      bench.port.holdResults = true
      engine.reloadCurrentItem()
      bench.port.releaseResults()
      let refused = refuseALoad(bench, engine)
      let queued = receiverQueue(bench, refused: refused)
      engine.reloadCurrentItem()
      check("aReplayTailOnItsWayGoesOnWhenALoadIsRefused", queued == all && receiverQueue(bench, refused: refused) == all)
    }

    // A window the channel refused under a load it refused too: the enqueue ends on its error, as with no load.
    do {
      let bench = Bench()
      let engine = playingOne(bench)
      let enqueued = (1...longQueue).map { "x-\($0)" }
      bench.port.holdResults = true
      engine.enqueue(itemIds: enqueued)
      // Five windows taken, the sixth refused.
      for _ in 1...4 { bench.port.releaseResults() }
      bench.port.sendError = "down"
      bench.port.releaseResults()
      let refusedWindow = bench.port.sent.count - 1
      let refused = refuseALoad(bench, engine).union([refusedWindow])
      check(
        "aWindowRefusedUnderARefusedLoadReportsItsError",
        bench.delegate.errors == ["down"]
          && receiverQueue(bench, refused: refused) == ["t-1"] + Array(enqueued.prefix(5 * CastEngineConstants.maxQueueItems))
      )
    }

    // An item added while a replay was on its way went out before the replay's tail, so the receiver played
    // it after the replayed window instead of at the end.
    do {
      let bench = Bench()
      let all = (1...longQueue).map { "t-\($0)" }
      let engine = playingOne(bench, Array(all.dropFirst()))
      bench.port.holdResults = true
      engine.reloadCurrentItem()
      engine.enqueue(itemIds: ["x-1"])
      bench.port.holdResults = false
      bench.port.releaseResults()
      let queued = receiverQueue(bench)
      engine.reloadCurrentItem()
      check("anEnqueueAskedDuringAReplayGoesAfterItsTail", queued == all + ["x-1"] && receiverQueue(bench) == all + ["x-1"])
    }

    // An item added while a long enqueue still had windows to send went out between two of them.
    do {
      let bench = Bench()
      let engine = playingOne(bench)
      let enqueued = (1...longQueue).map { "x-\($0)" }
      bench.port.holdResults = true
      engine.enqueue(itemIds: enqueued)
      bench.port.releaseResults()
      engine.enqueue(itemIds: ["y-1"])
      bench.port.holdResults = false
      bench.port.releaseResults()
      let queued = receiverQueue(bench)
      engine.reloadCurrentItem()
      let expected = ["t-1"] + enqueued + ["y-1"]
      check("anEnqueueAskedDuringALongOneGoesAfterIt", queued == expected && receiverQueue(bench) == expected)
    }

    // A replay on its way when a load the channel refused went out: the receiver took the replay, which
    // carried the enqueues on their way, and those enqueues went on after it, so their items came twice.
    do {
      let bench = Bench()
      let engine = playingOne(bench)
      bench.port.holdResults = true
      engine.enqueue(itemIds: (1...50).map { "x-\($0)" })
      engine.enqueue(itemIds: (1...CastEngineConstants.maxQueueItems).map { "y-\($0)" })
      engine.reloadCurrentItem()
      let queued = receiverQueue(bench, refused: refuseALoad(bench, engine))
      check("aLoadRefusedUnderAReplaySendsNothingTwice", !queued.isEmpty && Set(queued).count == queued.count)
    }

    // A replay once the receiver reported a load the channel had not answered yet: it carried the
    // enqueues that load held, items of the queue it replaced.
    do {
      let bench = Bench()
      let engine = playingOne(bench)
      bench.port.holdResults = true
      engine.enqueue(itemIds: ["x-1"])
      engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "b-1")])) { _ in }
      bench.media.report(snapshot(customData: ours(["itemId": "b-1", "playSessionId": "ps-3"])), position: 0)
      engine.reloadCurrentItem()
      check("aReplayCarriesNothingOfTheQueueALoadReplaced", itemIds(bench.sentMessages().last) == ["b-1"])
    }

    // The phase and the state listener: what the remote screen shows comes from them.

    func countStateChanges(_ engine: CastEngine) -> () -> Int {
      var changes = 0
      engine.onStateChanged = { changes += 1 }
      return { changes }
    }

    // Media another sender loaded: the remote screen shows what its Cast metadata says, the reduced player (PR 6).
    do {
      let bench = Bench()
      let engine = bench.engine()
      let changes = countStateChanges(engine)
      bench.media.report(snapshot(customData: nil, title: "Big Buck Bunny", imageUrl: "https://other.example.test/bbb.jpg"))
      var ok = engine.foreign && engine.mediaTitle == "Big Buck Bunny"
        && engine.mediaImageUrl == "https://other.example.test/bbb.jpg" && engine.phase == .playing
      let before = changes()
      // Another track of the same app: nothing but the metadata changed, and the screen follows it.
      bench.media.report(snapshot(customData: nil, title: "Elephants Dream", imageUrl: nil))
      ok = ok && engine.mediaTitle == "Elephants Dream" && engine.mediaImageUrl == nil && changes() == before + 1
      // Gone from the TV: nothing is left of it.
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled", customData: nil, hasMedia: false))
      bench.clock.advance(CastEngineConstants.stopHoldMs)
      check(
        "aForeignMediaPublishesItsTitleAndImage",
        ok && !engine.foreign && engine.mediaTitle == nil && engine.phase == .none && engine.stopRequested
      )
    }

    // What the TV really plays is the receiver's word: its customData names the method, and a reload's new
    // play session (another cap) another one, which the remote screen hears of.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5, ["playSessionId": "ps-1", "playMethod": "DirectPlay"])
      var ok = engine.playMethod == "DirectPlay"
      let changes = countStateChanges(engine)
      bench.media.report(snapshot(customData: ours(["playSessionId": "ps-2", "playMethod": "Transcode"])))
      ok = ok && engine.playMethod == "Transcode" && changes() == 1
      // Media another sender loaded names none.
      bench.media.report(snapshot(customData: nil, title: "Big Buck Bunny"))
      check("thePlayMethodComesFromTheReceiversCustomData", ok && engine.playMethod == nil)
    }

    // The receiver names its item even when another server sent it: the JS asks the server, and needs the title
    // the TV shows when the server does not know it.
    do {
      let bench = Bench()
      let engine = bench.engine()
      let image = "https://jellyfin.example.test/Items/item-1/Images/Primary"
      bench.media.report(snapshot(title: "Episode 2", imageUrl: image))
      check(
        "aReceiverItemIsNotForeignAndKeepsItsTitle",
        !engine.foreign && engine.currentItemId == "item-1" && engine.mediaTitle == "Episode 2" && engine.mediaImageUrl == image
      )
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      let changes = countStateChanges(engine)
      bench.media.report(snapshot(), position: 1)
      var ok = engine.phase == .playing && changes() == 1
      bench.clock.advance(CastEngineConstants.progressIntervalMs)
      bench.media.report(snapshot(), position: 3)
      ok = ok && changes() == 1
      bench.media.report(snapshot(playerState: "paused", streamPosition: 3))
      ok = ok && engine.phase == .paused && changes() == 2
      bench.media.report(snapshot(playerState: "paused", customData: ours(["subtitleStreamIndex": 4]), streamPosition: 3))
      ok = ok && changes() == 3
      bench.media.report(snapshot(playerState: "paused", customData: ours(["itemId": "item-2", "playSessionId": "ps-2"]), streamPosition: 3))
      check("aStatusChangeTellsTheStateListenerButAPositionTickDoesNot", ok && changes() == 4)
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.load(server: server, request: ReceiverPlayRequest(items: ["e-1", "e-2"].map { ReceiverItem(id: $0) })) { _ in }
      let changes = countStateChanges(engine)
      bench.media.report(snapshot(customData: ours(["itemId": "e-1", "playSessionId": "ps-2"])), position: 0)
      let first = engine.queueItemIds == ["e-1", "e-2"] && engine.playingIndex == 0
      let afterLoad = changes()
      bench.media.report(snapshot(customData: ours(["itemId": "e-2", "playSessionId": "ps-3"])), position: 0)
      check("theQueueAndItsIndexFollowTheReceiver", first && engine.playingIndex == 1 && changes() == afterLoad + 1)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished"))
      var ok = engine.phase == .between
      bench.clock.advance(5_000)
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["itemId": "item-2", "playSessionId": "ps-2"])))
      ok = ok && engine.phase == .loading
      bench.media.report(snapshot(customData: ours(["itemId": "item-2", "playSessionId": "ps-2"])))
      check("aFinishedItemIsBetweenUntilTheNextOneLoads", ok && engine.phase == .playing)
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "idle", idleReason: "finished"))
      let changes = countStateChanges(engine)
      bench.clock.advance(CastEngineConstants.nextItemWaitMs - 1)
      let between = engine.phase == .between
      bench.clock.advance(1)
      check("theEndOfTheQueueIsEndedAfterTheWait", between && engine.phase == .ended && changes() == 1)
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      let changes = countStateChanges(engine)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled", streamPosition: 0), position: 0)
      bench.clock.advance(CastEngineConstants.stopHoldMs)
      let stopped = engine.phase == .stopped && engine.stopRequested && changes() == 2
      engine.play()
      let options = bench.sentMessages().first?["options"] as? [String: Any] ?? [:]
      check(
        "aStopFromTheReceiverIsStoppedAndPlayResumesWhereItWas",
        stopped && (options["startPositionTicks"] as? NSNumber)?.int64Value == 425_000_000 && engine.phase == .loading
          && changes() == 3
      )
    }

    // Two statuses without media in a row (review M13): only the second says a stop was asked, and nothing else the
    // listener hears changes with it. It is heard all the same, or the remote screen never closes as stopped.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.media.report(snapshot(playerState: "idle", customData: nil, hasMedia: false), position: 0)
      let before = !engine.stopRequested
      let changes = countStateChanges(engine)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled", customData: nil, hasMedia: false), position: 0)
      bench.clock.advance(CastEngineConstants.stopHoldMs)
      check(
        "aStopAfterAnotherStatusWithoutMediaTellsTheStateListener",
        before && engine.stopRequested && changes() == 1
      )
    }

    // iOS only: the SDK drops the media from the status the receiver stops on, then the status itself
    // (the bench, 17/11: idle cancelled without media, then none). The item stays, stopped, and Play
    // casts it again where it stopped, as on Android where the status keeps the media.
    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.media.report(snapshot(playerState: "idle", idleReason: "cancelled", customData: nil, hasMedia: false), position: 0)
      let stopped = engine.phase == .stopped
      bench.media.reportNoStatus()
      bench.clock.advance(CastEngineConstants.stopHoldMs)
      let still = engine.phase == .stopped && engine.stopRequested
      engine.play()
      let sent = bench.sentMessages()
      let options = sent.first?["options"] as? [String: Any] ?? [:]
      let ids = (options["items"] as? [[String: Any]] ?? []).map { $0["Id"] as? String }
      check(
        "aStopWhoseStatusLosesTheMediaStaysStoppedAndPlayCastsTheItemAgain",
        stopped && still && sent.count == 1 && sent[0]["command"] as? String == "PlayNow" && ids == ["item-1"]
          && (options["startPositionTicks"] as? NSNumber)?.int64Value == 425_000_000 && bench.media.calls.isEmpty
          && bench.logs.filter { $0 == "stopped without media, item kept" }.count == 1
      )
    }

    // iOS only: stopped from the TV while our item buffers, the SDK drops the media with no reason, or the status
    // itself (the bench, 25/11): a stop all the same once nothing with media follows, the item stays and Play casts it
    // again.
    for drop in [snapshot(playerState: "idle", customData: nil, hasMedia: false), nil] as [CastMediaSnapshot?] {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["itemId": "item-2", "playSessionId": "ps-2"])), position: 0)
      if let drop { bench.media.report(drop, position: 0) } else { bench.media.reportNoStatus() }
      let held = engine.phase == .loading && !engine.stopRequested && engine.currentItemId == "item-2"
      bench.clock.advance(CastEngineConstants.stopConfirmMs)
      let stopped = held && engine.phase == .stopped && engine.stopRequested && engine.currentItemId == "item-2"
      engine.play()
      let options = bench.sentMessages().first?["options"] as? [String: Any] ?? [:]
      let ids = (options["items"] as? [[String: Any]] ?? []).map { $0["Id"] as? String }
      check(
        "aStopWhileOurItemBuffersStaysStoppedAndPlayCastsItAgain \(drop == nil ? "no status" : "idle")",
        stopped && ids == ["item-2"] && bench.logs.filter { $0 == "stopped without media, item kept" }.count == 1
      )
    }

    // The same drop while our item buffers can be a stream the receiver starts again (a transcode restarting), the
    // item playing on: no stop is said, and the remote player does not close.
    for drop in [snapshot(playerState: "idle", customData: nil, hasMedia: false), nil] as [CastMediaSnapshot?] {
      let bench = Bench()
      let engine = bench.playing()
      bench.media.report(snapshot(playerState: "buffering", customData: ours(["itemId": "item-2", "playSessionId": "ps-2"])), position: 0)
      if let drop { bench.media.report(drop, position: 0) } else { bench.media.reportNoStatus() }
      // The remote player closes on a stop said: none until the wait is over.
      let held = engine.phase == .loading && !engine.stopRequested
      bench.media.report(snapshot(customData: ours(["itemId": "item-2", "playSessionId": "ps-3"])), position: 0)
      bench.clock.advance(CastEngineConstants.stopConfirmMs)
      check(
        "aDropWhileOurItemBuffersThenPlaysOnIsNoStop \(drop == nil ? "no status" : "idle")",
        held && engine.phase == .playing && !engine.stopRequested && engine.currentItemId == "item-2"
      )
    }

    // Media dropped on anything else is let go, as before: an interruption, no status while it plays, or while a
    // load is on its way. The log says on what.
    let interrupted = snapshot(playerState: "idle", idleReason: "interrupted", customData: nil, hasMedia: false)
    for (what, buffers, loads, drop) in [
      ("interrupted", false, false, interrupted), ("no status, playing", false, false, nil), ("no status, loading", true, true, nil),
    ] as [(String, Bool, Bool, CastMediaSnapshot?)] {
      let bench = Bench()
      let engine = bench.playing()
      if buffers { bench.media.report(snapshot(playerState: "buffering"), position: 0) }
      if loads { engine.load(server: server, request: ReceiverPlayRequest(items: [ReceiverItem(id: "item-2")])) { _ in } }
      if let drop { bench.media.report(drop, position: 0) } else { bench.media.reportNoStatus() }
      let line = drop == nil ? "media dropped on no status" : "media dropped on idle interrupted"
      check(
        "mediaDroppedOnAnythingElseIsLetGoAndLogged \(what)",
        engine.currentItemId == nil && !engine.stopRequested && bench.logs.contains(line)
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing()
      let changes = countStateChanges(engine)
      bench.source.listener?.castSessionDidSuspend(sessionId: "session-1")
      check(
        "aSuspendedSessionKeepsTheEngineAndSaysReconnecting",
        engine.reconnecting && changes() == 1 && bench.source.listener != nil && engine.currentItemId == "item-1"
          && engine.phase == .playing
      )
    }

    do {
      let bench = Bench()
      let engine = bench.playing(42.5)
      bench.source.listener?.castSessionDidSuspend(sessionId: "session-1")
      let changes = countStateChanges(engine)
      let media2 = FakeMedia()
      bench.source.listener?.castSessionDidResume(FakeSession(media: media2))
      let resumed = !engine.reconnecting && changes() == 1 && media2.statusRequests == 1
      media2.report(snapshot(playerState: "paused", customData: ours(["itemId": "item-2", "playSessionId": "ps-2"]), streamPosition: 90))
      check(
        "aResumedSessionReadsPositionPauseAndItemAgain",
        resumed && engine.currentItemId == "item-2" && close(engine.getCurrentPosition(), 90) && engine.isPaused()
          && bench.delegate.pauses.last == true && engine.phase == .paused
      )
    }

    do {
      let bench = Bench()
      check("theCastEngineCannotChangeSpeed", !bench.engine().canChangeSpeed)
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      let none = engine.phase == .none
      engine.seekTo(position: 10, exact: false)
      engine.seekBy(offset: 5)
      check("aSeekWithNothingLoadedIsNotSent", none && bench.media.seeks.isEmpty && bench.port.sent.isEmpty)
    }

    do {
      let bench = Bench()
      let engine = bench.engine()
      engine.setAudioTrack(2)
      engine.setSubtitleTrack(3)
      engine.disableSubtitles()
      check("aTrackChangeWithNothingLoadedIsNotSent", bench.port.sent.isEmpty && audio(engine) == -1 && subtitle(engine) == -1)
    }

    if failures.isEmpty {
      print("PASS: Cast engine (\(cases) cases)")
    } else {
      failures.forEach { print("FAIL: " + $0) }
      exit(1)
    }
  }
}
