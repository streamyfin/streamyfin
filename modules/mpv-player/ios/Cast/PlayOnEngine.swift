import Foundation

/// What a Play On device plays, as JS publishes it (PlayOnPlaybackRecord in Cast.types.ts, without the device).
struct PlayOnPlayback: Equatable {
  var phase: RemotePhase
  var reconnecting = false
  var stopRequested = false
  var itemId: String?
  var title: String?
  var imageUrl: String?
  var playMethod: String?
  /// What plays can go on on this phone: a video of this server, neither live TV nor audio.
  var goesOnHere = false
  var positionSec: Double = 0
  var durationSec: Double = 0
  var audioIndex = -1
  var subtitleIndex = -1
  var queueItemIds: [String] = []
  var playingIndex = -1
  /// 0 to 1; nil for a device without one.
  var volume: Double?
  var muted = false
  var capabilities: PlayOnCapabilities
}

/// The engine of a Play On session, which plays nothing: it shows what JS last published of the device and turns each
/// press into one action; what a press changes shows once JS publishes it. A press the device's capabilities leave out
/// sends nothing. Main thread only; after `shutdown()` it says and sends nothing. Android: PlayOnEngine.kt.
final class PlayOnEngine: RemoteEngine {
  /// Past the 30 s JS takes to answer, so that only a JS that never answers ends a load here.
  static let loadTimeoutMs: Double = 35_000
  /// A sought position is shown until the device reports this close to it, or this long has passed: a device reports
  /// every few seconds, and a report from before the seek would bring the bar back.
  static let seekSettleSec: Double = 5
  static let seekHoldMs: Double = 8_000
  static let noReloadError = "A Play On device has no reload"
  static let goneError = "The Play On session is over"

  private struct Hold {
    let target: Double
    let since: Double
  }

  private struct Pending {
    let requestId: String
    let completion: (CastLoadResult) -> Void
    let cancelTimeout: () -> Void
  }

  weak var delegate: PlayerEngineDelegate?
  var onStateChanged: (() -> Void)?

  private let now: () -> Double
  private let schedule: (Double, @escaping () -> Void) -> (() -> Void)
  private let send: (PlayOnAction) -> Void
  private var state: PlayOnPlayback?
  private var hold: Hold?
  private var pending: Pending?
  private var saidReady = false
  private var stopped = false

  /// `now` in milliseconds; `send` gets one action per press.
  init(
    now: @escaping () -> Double, schedule: @escaping (Double, @escaping () -> Void) -> (() -> Void),
    send: @escaping (PlayOnAction) -> Void
  ) {
    self.now = now
    self.schedule = schedule
    self.send = send
  }

  // MARK: - What JS publishes

  func publish(_ next: PlayOnPlayback) {
    guard !stopped else { return }
    let previous = state
    if next.itemId != previous?.itemId {
      hold = nil
      saidReady = false
    }
    state = next
    let loading = Self.isLoading(next.phase)
    if previous == nil || loading != Self.isLoading(previous!.phase) {
      delegate?.engine(self, didChangeLoading: loading)
    }
    if previous == nil || Self.isPaused(next.phase) != Self.isPaused(previous!.phase) {
      delegate?.engine(self, didChangePause: Self.isPaused(next.phase))
    }
    if next.durationSec > 0 && !saidReady {
      saidReady = true
      delegate?.engine(self, didBecomeReadyToSeek: true)
    }
    if let target = heldTarget, abs(next.positionSec - target) > Self.seekSettleSec {
      // The bar stays where it was asked to go.
    } else {
      hold = nil
      delegate?.engine(self, didUpdateProgress: next.positionSec, duration: next.durationSec, cacheSeconds: 0)
    }
    onStateChanged?()
  }

  /// JS's answer to the load `requestId` asked; one a newer load replaced, or that timed out, is not heard.
  func answer(requestId: String, result: CastLoadResult) {
    guard pending?.requestId == requestId else { return }
    settle(result)
  }

  /// JS's RemoteLoadResult as native reads a load's end.
  static func loadResult(outcome: String, error: String?) -> CastLoadResult {
    switch outcome {
    case "loaded": return .settled(.loaded)
    case "superseded": return .settled(.superseded)
    case "timedOut": return .settled(.timedOut)
    case "failed":
      return .settled(.failed(error.flatMap(ReceiverLoadError.init) ?? .playbackFailed, .unparsed(error ?? "")))
    default: return .notSent(error ?? outcome)
    }
  }

  /// A press that is the device's own: the navigation pad, a text, a message.
  func press(_ action: PlayOnAction) {
    guard !stopped else { return }
    send(action)
  }

  private static func isLoading(_ phase: RemotePhase) -> Bool { phase == .loading || phase == .between }

  private static func isPaused(_ phase: RemotePhase) -> Bool { phase != .playing && !isLoading(phase) }

  private var heldTarget: Double? {
    guard let hold, now() - hold.since < Self.seekHoldMs else { return nil }
    return hold.target
  }

  private func settle(_ result: CastLoadResult) {
    guard let settled = pending else { return }
    pending = nil
    settled.cancelTimeout()
    settled.completion(result)
  }

  // MARK: - RemoteEngine

  var phase: RemotePhase { state?.phase ?? .none }
  var stopRequested: Bool { state?.stopRequested == true }
  var reconnecting: Bool { state?.reconnecting == true }
  var queueItemIds: [String] { state?.queueItemIds ?? [] }
  var playingIndex: Int { state?.playingIndex ?? -1 }
  // JS knows every item a Jellyfin device plays.
  var foreign: Bool { false }
  var mediaTitle: String? { state?.title }
  var mediaImageUrl: String? { state?.imageUrl }
  var playMethod: String? { state?.playMethod }
  // Nothing until the first record says what: nil would draw every control, as for a Cast receiver.
  var capabilities: PlayOnCapabilities? { state?.capabilities ?? PlayOnCapabilities() }
  var goesOnHere: Bool { state?.goesOnHere == true }

  // JS holds the server and the token; neither goes into a load.
  func useServer(_ server: ReceiverServer) {}

  func load(
    server: ReceiverServer, request: ReceiverPlayRequest, sessionId: String?,
    completion: @escaping (CastLoadResult) -> Void
  ) {
    guard !stopped else { return completion(.notSent(Self.goneError)) }
    // A load naming a Cast session was meant for a receiver, not for this device.
    guard sessionId == nil else { return completion(.notSent(ReceiverChannelHub.otherSessionError)) }
    settle(.settled(.superseded))
    let requestId = UUID().uuidString
    pending = Pending(
      requestId: requestId, completion: completion,
      cancelTimeout: schedule(Self.loadTimeoutMs) { [weak self] in self?.settle(.settled(.timedOut)) }
    )
    send(.load(requestId: requestId, request: request))
  }

  func reloadCurrentItem(
    server: ReceiverServer, subtitleStreamIndex: Int?, audioStreamIndex: Int?,
    completion: @escaping (CastLoadResult) -> Void
  ) {
    completion(.notSent(Self.noReloadError))
  }

  // MARK: - Transport

  func start() throws {}

  // The session was left on purpose: its load was replaced by that, not refused.
  func shutdown() {
    stopped = true
    settle(.settled(.superseded))
  }

  func destroy() { shutdown() }
  // JS chooses what plays: there is no stream to load.
  func loadVideo(config: VideoLoadConfig, force: Bool) {}

  func play() { press(.play) }
  func pause() { press(.pause) }
  func requestPlaying(_ playing: Bool) { press(playing ? .play : .pause) }

  func seekTo(position target: Double, exact: Bool) {
    guard !stopped, capabilities?.seek == true, target.isFinite else { return }
    let duration = getDuration()
    let clamped = max(0, duration > 0 ? min(target, duration) : target)
    hold = Hold(target: clamped, since: now())
    send(.seek(positionSec: clamped))
    // As a published position does: the bar goes there at once.
    delegate?.engine(self, didUpdateProgress: clamped, duration: duration, cacheSeconds: 0)
  }

  func seekBy(offset: Double) { seekTo(position: getCurrentPosition() + offset, exact: false) }
  func requestSeek(to position: Double) { seekTo(position: position, exact: false) }
  func requestSeek(by offset: Double) { seekBy(offset: offset) }
  func setSpeed(speed: Double) {}

  var intendedPlayState: Bool { !isPaused() }
  var canChangeSpeed: Bool { false }
  func isPaused() -> Bool { Self.isPaused(phase) }
  func getCurrentPosition() -> Double { heldTarget ?? state?.positionSec ?? 0 }
  func getDuration() -> Double { state?.durationSec ?? 0 }
  func getSpeed() -> Double { 1 }

  // MARK: - Queue and volume

  var currentItemId: String? { state?.itemId }
  var targetVolume: Double? { state?.volume }

  func skipToNext() {
    if capabilities?.skip == true { press(.next) }
  }

  func skipToPrevious() {
    if capabilities?.skip == true { press(.previous) }
  }

  // The device's queue is the list a load sends.
  func enqueue(itemIds: [String]) {}

  func setTargetVolume(_ level: Double) {
    if capabilities?.volume == true { press(.volume(level: min(max(level, 0), 1))) }
  }

  func setMute(_ muted: Bool) {
    if capabilities?.mute == true { press(.mute(muted: muted)) }
  }

  // MARK: - Tracks

  func getAudioTracks(completion: @escaping ([[String: Any]]) -> Void) { completion([]) }
  func getSubtitleTracks(completion: @escaping ([[String: Any]]) -> Void) { completion([]) }
  func getCurrentAudioTrack(completion: @escaping (Int) -> Void) { completion(state?.audioIndex ?? -1) }
  func getCurrentSubtitleTrack(completion: @escaping (Int) -> Void) { completion(state?.subtitleIndex ?? -1) }

  func setAudioTrack(_ trackId: Int) {
    if capabilities?.audioTracks == true { press(.audio(index: trackId)) }
  }

  func setSubtitleTrack(_ trackId: Int) {
    if capabilities?.subtitleTracks == true { press(.subtitle(index: trackId)) }
  }

  func disableSubtitles() { setSubtitleTrack(-1) }
  func addSubtitleFile(url: String, select: Bool) {}

  // MARK: - A local decoder's own: nothing here

  func setNowPlayingMetadata(_ metadata: [String: String], artworkHeaders: [String: String]?) {}
  func setSkipIntervals(forward: Double, backward: Double) {}
  func setAudioDelay(_ seconds: Double) {}
  func setVolumeBoost(_ percent: Int) {}
  func setDialogueBoost(_ enabled: Bool) {}
  func setMonoDownmix(_ enabled: Bool) {}
}
