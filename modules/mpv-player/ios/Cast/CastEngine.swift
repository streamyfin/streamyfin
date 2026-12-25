import Foundation

enum CastEngineError: Error {
  case noSession
}

/// Plays Jellyfin items on the Cast receiver behind the TransportEngine and QueueEngine faces: the
/// media channel carries play, pause and the seeks the receiver does in place, the receiver's bus the
/// rest. It decodes nothing and reaches the SDK only through its ports (spec §4.2).
///
/// It runs on the main thread, as its port and hub callbacks do; the getters read a copy of the state
/// under a lock, so a host may call them from anywhere.
///
/// Track ids are Jellyfin MediaStream indexes, not the bridge-facing ids TransportEngine names: the
/// receiver picks its streams by index, and the chrome already emits that index (spec §3.3).
final class CastEngine: RemoteEngine {
  /// Runs a block after a delay in milliseconds and returns what cancels it: the progress tick, the
  /// reload deadline. The main queue in the app, a manual clock in the checks.
  typealias Delivery = (Double, @escaping () -> Void) -> (() -> Void)

  static let noSessionError = "No connected Cast session"
  static let nothingLoadedError = "The receiver has no item of ours loaded to play again"
  static let unencodableError = "The PlayNow message could not be built"
  static let urlLoadError = "The Cast engine plays Jellyfin items, not URLs"
  static let playbackError = "The receiver stopped on a playback error"
  static let sessionReplacedError = "The Cast session was replaced"
  static let positionError = "The position is out of the receiver's range"

  weak var delegate: PlayerEngineDelegate?
  weak var bindingListener: CastBindingListener?
  var onStateChanged: (() -> Void)?
  private(set) var intendedPlayState = false

  /// Whether the receiver's Jellyfin identity was this sender's at the binding. The receiver takes the
  /// name of every named message and the Cast device's id as its DeviceId, so it is this sender's from
  /// its first message on. Nothing on iOS says who started the app: media there at the binding means
  /// another sender spoke first; otherwise it is not known (spec §5.4).
  private(set) var receiverIdentityIsOurs: Bool?

  private var server: ReceiverServer
  private let sessions: CastSessionSource
  private let hub: ReceiverChannelHub
  private let deliver: Delivery
  private let log: (String) -> Void

  private var session: CastSessionPort?
  // The id the binding was made with. Android's CastSession answers null once the SDK has ended it,
  // after a suspend it could not resume (Task 14, run 4), so the end is matched and reported under this.
  private var boundSessionId: String?
  private var media: CastMediaPort?
  private var bus: ReceiverSubscription?
  // The hub, the session source and the media client hold their listeners weakly: the engine keeps them.
  private var mediaEar: MediaEar?
  private var busEar: BusEar?
  private var sessionEar: SessionEar?

  // What the last status said. `ours` is nil without media (but through a stop, see keptStopped), and
  // for media another sender loaded, which carries no customData.
  private var ours: ReceiverCustomData?
  private var hasMedia = false
  private var title: String?
  private var imageUrl: String?
  private var playerState = State.unknown
  private var idleReason: String?
  // A load of ours failed and the TV shows what it held before it: see `afterFailedLoad`.
  private var failedLoadLeft = false
  private var position = 0.0
  private var itemDuration = 0.0
  private var volume: Double?
  private var playSessionId: String?

  // The customData does not follow a track change (spec §3.3): the latest of what the bus reported
  // and what was sent wins, until the next play session brings its own.
  private var chosenAudio: Int?
  private var chosenSubtitle: Int?

  // A subtitle picked while the receiver loads: sent then, the receiver names it in its reports and turns no track
  // on (bench, 18/11, 3 times out of 4); sent at the buffering that follows, the receiver turns it off again as its
  // load completes, with the track that load named (3 times out of 3). It goes once the receiver plays, in this play
  // session.
  private struct SubtitleOnceLoaded {
    let index: Int
    let previous: Int?
  }

  private var subtitleOnceLoaded: SubtitleOnceLoaded?

  // A subtitle asked for that the TV has not reported yet: a report naming another can be from before it took this one,
  // so it waits in `latest`, and counts once the wait ends (the user changed it on the TV, or the TV did not take it).
  private final class SubtitleAsked {
    let index: Int
    var cancelTimer: () -> Void = {}
    var heardAnother = false
    var latest: Int?

    init(index: Int) { self.index = index }
  }

  private var subtitleAsked: SubtitleAsked?

  // Whether the receiver has played or paused in this play session: until then its load has not completed, and a
  // buffering status is that load, not a stall.
  private var sessionPlayed = false

  // The play session a reload of ours started, until the receiver plays it: its stream reports 0 until then (bench,
  // 18/11, 3 times out of 3), and the reload's target is where it starts.
  private var reloadStarting = false

  private var reportedPause: Bool?
  private var reportedLoading: Bool?
  private var readyToSeekFor: String?
  private var cancelTick: (() -> Void)?

  // A reload the receiver runs for a Seek it cannot do in place or a track change. The position stays
  // on its target until the new play session reports: the old customData with the new currentTime
  // would land on the old start plus the new time.
  private struct Reload {
    let tracker: ReceiverLoadTracker
    let cancelTimer: () -> Void
    // What the request changed that the receiver has to confirm: the chosen track.
    let undo: () -> Void
    let itemId: String?
    var completion: (CastLoadResult) -> Void = { _ in }
    // A quality reload a PlayNow replaced before it loaded: the cap it claimed goes back, the menu marking no pick.
    var releaseCap: () -> Void = {}
  }

  private var reload: Reload?

  private final class PendingLoad {
    let tracker: ReceiverLoadTracker
    let completion: (CastLoadResult) -> Void
    var cancelTimer: () -> Void = {}

    init(tracker: ReceiverLoadTracker, completion: @escaping (CastLoadResult) -> Void) {
      self.tracker = tracker
      self.completion = completion
    }
  }

  private var pendingLoad: PendingLoad?

  // Sent and no status since: the media still there is the item before, its progress is not the item sent's, during
  // the load or after it failed (the bench, 09/12: a send that timed out showed 5:00, the end of the item before).
  private var sentAwaitsStatus = false

  // Where that item before really is, and its duration, while the item sent shows its own: a command after a send the TV
  // did not take acts on what the TV plays, from there, and not from where the item sent would have started.
  private var displacedPosition = 0.0
  private var displacedDuration = 0.0
  private var tvPosition: Double { sentAwaitsStatus ? displacedPosition : position }
  private var tvDuration: Double { sentAwaitsStatus ? displacedDuration : itemDuration }

  // A NextTrack or PreviousTrack the receiver runs: it stops the item it plays before it loads the one asked for, an idle
  // cancelled status a stop from the TV's remote gives too. Until another item or play session reports, or the load's
  // time runs out, the skip counts as a load, or the remote player closes on Next (review of #2646).
  private final class PendingSkip {
    let fromItemId: String?
    let fromPlaySession: String?
    var cancelTimer: () -> Void = {}

    init(fromItemId: String?, fromPlaySession: String?) {
      self.fromItemId = fromItemId
      self.fromPlaySession = fromPlaySession
    }
  }

  private var pendingSkip: PendingSkip?

  // A stop no send of ours explains: another sender's Next or Play stops the item the receiver plays before it loads the
  // next one, as a stop from the TV's remote does, and the remote player closed between the two (bench, 14/12). Each
  // stop waits once for another item before it is heard: `stopHold` cancels that wait, `stopWaitStarted` says the
  // stop shown started it, so a stop read before its first state went out is not one yet.
  private var stopHold: (() -> Void)?
  private var stopWaitStarted = false

  // A quality asked for while a load or a reload is on its way, or before the receiver plays the stream one started.
  // Between the two streams of a reload the receiver plays nothing, so a pick then was refused while the menu marked
  // it (bench, 18/11, 2 times out of 2): the last one asked for goes once the one on its way has settled and the
  // receiver plays, from where it plays.
  /// A subtitle the server just downloaded waits the same way, going with the quality when both wait: `namesCap` is
  /// false while only a subtitle asked.
  private struct QueuedReload {
    let server: ReceiverServer
    let completion: (CastLoadResult) -> Void
    var namesCap = true
    var subtitle: QueuedSubtitle?
  }

  // `itemId` is the item the TV played when it was asked, the one its index belongs to.
  private final class QueuedSubtitle {
    let index: Int
    let audio: Int?
    let itemId: String?
    let completion: (CastLoadResult) -> Void
    var cancelTimer: () -> Void = {}

    init(index: Int, audio: Int?, itemId: String?, completion: @escaping (CastLoadResult) -> Void) {
      self.index = index
      self.audio = audio
      self.itemId = itemId
      self.completion = completion
    }

    func settle(_ outcome: ReceiverLoadOutcome) {
      cancelTimer()
      completion(.settled(outcome))
    }
  }

  private var queuedReload: QueuedReload?

  // The quality reload whose cap `server` holds until the receiver plays under it: one the TV never took gives the
  // cap it plays back, unless a later load or server named another since (review of #2641).
  private var capOwner: AnyObject?

  // What this engine cast, the load's items then the enqueued ones: the receiver's PlayNow replaces
  // its whole queue, so a reload sends it again.
  private var queue: [ReceiverItem] = []

  // Where in `queue` the receiver plays: it names the item, not which copy of one queued twice.
  private(set) var playingIndex = -1

  // Bumped by each load: a send result that comes back after a newer load (Android's Play Services
  // hands it over later) no longer describes the receiver's queue.
  private var queueGeneration = 0

  // The queue each load on its way replaced, by generation, with the generation that queue came from:
  // a send the channel refuses goes back to it, and so does the newer load sent over the refused one,
  // the receiver never having taken it, whichever of the two the channel refuses first.
  private struct QueueState {
    let server: ReceiverServer
    let items: [ReceiverItem]
    let playingIndex: Int
    let held: Int
  }
  private var replaced: [Int: QueueState] = [:]

  // The generation whose queue the engine holds: a refusal gives an older one back.
  private var heldGeneration = 0

  // An enqueue's windows still to go, the first one on its way unless `waiting` its turn. A replay's PlayNow
  // drops from the receiver the windows sent before it, so the replay sends them again and holds those
  // enqueues until the channel settles it: a window taken meanwhile waits in `taken`, the next with it, and a
  // window refused leaves its `error` to the replay's outcome.
  private struct Enqueue {
    var generation: Int
    let binding: String?
    var windows: [[String]]
    var waiting = false
    var taken: [String] = []
    var error: String?
    /// The rest of a long load's list: it waits, and holds what was enqueued after it, until the receiver took the load.
    var untilLoaded = false
    /// Set once that load timed out, or a newer one replaced it: the receiver reporting the load's item later took it
    /// all the same, and the rest goes then. It lives with the rest: a newer load the channel refuses leaves both.
    var lateLoad: ReceiverLoadTracker?
  }
  private var enqueues: [Int: Enqueue] = [:]
  private var enqueueCount = 0

  // The replays whose PlayNow the channel has not settled: each holds the enqueues asked before it.
  private var replays: Set<Int> = []

  // The loads the channel has not settled, by generation, each with the id that holds the enqueues
  // asked before it: taken, its PlayNow replaced what they were for; refused, they go on.
  private var loads: [Int: Int] = [:]

  // Set once a load went out: the receiver sends its bus to the last sender that spoke, so after a
  // resume this engine speaks first to hear it again (spec §8, risk 6).
  private var busClaimed = false
  private var suspended = false

  // The receiver applies the envelope of every message, whatever its command: after a resume the bus
  // is reclaimed only for a playback this engine cast. An item of its queue proves nothing, nor does the
  // TV's last play session: another sender can cast the same item, or be what played last, and the
  // receiver would take this envelope for that playback.
  private var reclaimPending = false

  // The play session this engine knows it cast: one its load or reload settled on, or the next of its
  // queue the receiver went on to after an end of its own. It outlives a binding, as the TV plays on.
  private var ownPlaySession: String?

  // After IDLE + FINISHED the receiver fetches the next item before it buffers: the end waits.
  private var cancelEndWait: (() -> Void)?
  // A stop held while our item buffered, said when this fires: media back first cancels it.
  private var stopConfirm: (() -> Void)?

  // The play session the end waits after, kept past a status without media: the next item is this
  // engine's when that one was.
  private var finishedPlaySession: String?

  // The state the getters read, copied after each change.
  private struct Published {
    var position = 0.0
    var duration = 0.0
    var paused = true
    var itemId: String?
    var volume: Double?
    var audio = -1
    var subtitle = -1
  }

  private let lock = NSLock()
  private var published = Published()

  // What the state listener last heard: it hears again only when something but the position changed.
  private struct HeardState: Equatable {
    let phase: RemotePhase
    let reconnecting: Bool
    let itemId: String?
    let queue: [String]
    let playingIndex: Int
    let audio: Int
    let subtitle: Int
    let foreign: Bool
    let title: String?
    let imageUrl: String?
    let playMethod: String?
    // The screen closes on a Stop: one said by a status that changes nothing else is heard all the same.
    let stopRequested: Bool
  }

  private var heardState: HeardState?

  init(
    server: ReceiverServer, sessions: CastSessionSource, hub: ReceiverChannelHub,
    deliver: @escaping Delivery, log: @escaping (String) -> Void = { _ in }
  ) {
    self.server = server
    self.sessions = sessions
    self.hub = hub
    self.deliver = deliver
    self.log = log
  }

  // MARK: - Lifecycle

  func start() throws {
    onMain()
    // Bound already: binding again would subscribe and ask for a status a second time.
    guard session == nil else { return }
    guard let current = sessions.current, current.isConnected else { throw CastEngineError.noSession }
    guard bind(current) else { throw CastEngineError.noSession }
  }

  // The TV plays on: detaching sends nothing, and never ends the session.
  func shutdown() {
    onMain()
    detach()
  }

  // Forgets the item and keeps the binding, where the mpv engine rebuilds its handle to be loaded again.
  func destroy() {
    onMain()
    if let load = pendingLoad, let outcome = load.tracker.supersede() { settleLoad(load, outcome) }
    dropReload()
    dropQueuedReload()
    setLoading(isBuffering())
    // What ended is forgotten with the item: its end would come fifteen seconds later.
    endWait(false)
    stopTicking()
    ours = nil
    hasMedia = false
    title = nil
    imageUrl = nil
    playSessionId = nil
    chosenAudio = nil
    chosenSubtitle = nil
    subtitleOnceLoaded = nil
    endSubtitleAsk()
    position = 0
    itemDuration = 0
    readyToSeekFor = nil
    publishState()
    notifyState()
  }

  private func bind(_ session: CastSessionPort) -> Bool {
    self.session = session
    boundSessionId = session.sessionId
    volume = session.volume
    if let status = session.media?.status, status.hasMedia || status.customData != nil { receiverIdentityIsOurs = false }
    let sessionEar = SessionEar(engine: self)
    self.sessionEar = sessionEar
    sessions.listener = sessionEar
    let busEar = BusEar(engine: self)
    self.busEar = busEar
    let subscription = hub.subscribe(namespace: ReceiverProtocol.namespace, listener: busEar)
    // The hub, still on a session the SDK replaced, announces that one's ready inside the subscribe,
    // which loses this binding: nothing is left to listen to.
    guard self.session === session else {
      subscription.remove()
      return false
    }
    bus = subscription
    attachMedia(session.media)
    publishState()
    log("bound to session \(boundSessionId ?? "?")")
    return true
  }

  private func attachMedia(_ port: CastMediaPort?) {
    media?.listener = nil
    media = port
    guard let port else {
      mediaEar = nil
      return
    }
    let ear = MediaEar(engine: self, port: port)
    mediaEar = ear
    port.listener = ear
    port.requestStatus()
  }

  private func detach() {
    if let load = pendingLoad, let outcome = load.tracker.supersede() { settleLoad(load, outcome) }
    endWait(false)
    enqueues = [:]
    replays = []
    loads = [:]
    cancelStopConfirm()
    suspended = false
    media?.listener = nil
    media = nil
    mediaEar = nil
    bus?.remove()
    bus = nil
    busEar = nil
    sessions.listener = nil
    sessionEar = nil
    stopTicking()
    dropReload()
    endSkip()
    endStopHold()
    subtitleOnceLoaded = nil
    endSubtitleAsk()
    dropQueuedReload()
    reclaimPending = false
    // What was reported was reported to this host: the next one starts from nothing.
    reportedPause = nil
    reportedLoading = nil
    readyToSeekFor = nil
    if session != nil { log("detached from session \(boundSessionId ?? "?")") }
    session = nil
    boundSessionId = nil
    heardState = nil
  }

  // The SDK reports every session: only the bound one's suspend or end concerns the engine. Android's
  // CastSession answers null once ended, and a session that failed to start has no id: a report
  // without one is the bound session's only if it forgot its own.
  private func isBound(_ sessionId: String?) -> Bool {
    guard let bound = session else { return false }
    guard let sessionId else { return bound.sessionId == nil }
    return sessionId == boundSessionId
  }

  // A suspended session keeps the state and the pending load, whose deadline runs on (spec §2.4).
  fileprivate func suspendBinding(sessionId: String?) {
    guard isBound(sessionId), session != nil, !suspended else { return }
    suspended = true
    stopTicking()
    setLoading(true)
    log("session \(boundSessionId ?? "?") suspended")
    notifyState()
  }

  // A resume hands a new session object under the same id, with a new media client.
  fileprivate func resumeBinding(_ resumed: CastSessionPort) {
    guard session != nil else { return }
    guard resumed.sessionId == boundSessionId else {
      loseBinding(Self.sessionReplacedError)
      return
    }
    suspended = false
    session = resumed
    volume = resumed.volume
    attachMedia(resumed.media)
    publishState()
    log("session \(resumed.sessionId ?? "?") resumed")
    notifyState()
  }

  fileprivate func endBinding(sessionId: String?, error: String?) {
    guard isBound(sessionId) else { return }
    loseBinding(error)
  }

  fileprivate func loseBinding(_ error: String?) {
    guard session != nil else { return }
    let sessionId = boundSessionId
    log("binding lost session=\(sessionId ?? "nil") error=\(error ?? "nil")")
    detach()
    bindingListener?.castEngineDidLoseBinding(sessionId: sessionId, error: error)
  }

  fileprivate func onBusReady(sessionId: String) {
    guard session != nil else { return }
    guard sessionId == boundSessionId else {
      loseBinding(Self.sessionReplacedError)
      return
    }
    // SetVolume without a level changes no volume, but the receiver takes its envelope: it waits for
    // a status that shows what this engine cast.
    reclaimPending = busClaimed
  }

  // MARK: - Loading

  // VideoLoadConfig carries a URL only, and the receiver plays Jellyfin items.
  func loadVideo(config: VideoLoadConfig, force: Bool) {
    onMain()
    log("refused a URL load")
    delegate?.engine(self, didFailWithError: Self.urlLoadError)
  }

  func useServer(_ server: ReceiverServer) {
    onMain()
    if server.maxBitrate != nil { capOwner = nil }
    var next = server
    next.maxBitrate = server.maxBitrate ?? self.server.maxBitrate
    self.server = next
    // A load on its way that the channel then refuses gives the queue back under this account, not the one before.
    for (generation, state) in replaced {
      var renewed = server
      renewed.maxBitrate = server.maxBitrate ?? state.server.maxBitrate
      replaced[generation] = QueueState(server: renewed, items: state.items, playingIndex: state.playingIndex, held: state.held)
    }
    // A quality pick waiting for the stream goes under this account too, at the cap it was picked for.
    if let queued = queuedReload {
      var renewed = server
      renewed.maxBitrate = queued.server.maxBitrate
      queuedReload = QueuedReload(
        server: renewed, completion: queued.completion, namesCap: queued.namesCap, subtitle: queued.subtitle
      )
    }
  }

  /// Plays `request` on the receiver, the way JS does (spec §5.2): one PlayNow, settled by what the
  /// receiver reports, the first event winning, or never sent. A newer load supersedes this one.
  func load(
    server: ReceiverServer, request: ReceiverPlayRequest, sessionId: String?,
    completion: @escaping (CastLoadResult) -> Void
  ) {
    onMain()
    guard session?.isConnected == true else {
      completion(.notSent(Self.noSessionError))
      return
    }
    // The caller checked another session, which this one replaced: its play is not this TV's.
    if let sessionId, sessionId != boundSessionId {
      log("load refused: meant for session=\(sessionId), bound to session=\(boundSessionId ?? "?")")
      completion(.notSent(ReceiverChannelHub.otherSessionError))
      return
    }
    // A Cast message holds 64 KB: the PlayNow carries the window that starts the play, the items after it go
    // by PlayLast once the receiver took it, as a later `enqueue` would.
    let (first, later) = Self.firstWindow(request)
    let message: [String: Any]
    do {
      message = try ReceiverProtocol.playNow(server: server, request: first)
    } catch {
      completion(.notSent(String(describing: error)))
      return
    }
    queueGeneration += 1
    let generation = queueGeneration
    replaced[generation] = QueueState(server: self.server, items: queue, playingIndex: playingIndex, held: heldGeneration)
    heldGeneration = generation
    enqueueCount += 1
    let hold = enqueueCount
    loads[generation] = hold
    // The enqueues a replay on its way carries end with it: the receiver may take that replay, which holds them.
    if let replay = replays.max() { enqueues = enqueues.filter { $0.key > replay } }
    replays = []
    let receiverRequest = ReceiverProtocol.toReceiverRequest(first)
    self.server = server
    capOwner = nil
    queue = receiverRequest.items
    playingIndex = receiverRequest.startIndex ?? 0
    // The item sent shows where it was sent until a status of its own: not where the one before stopped or still
    // plays, nor that one's duration (the bench, 09/12: a load the receiver never answered showed 1:59).
    if !sentAwaitsStatus {
      displacedPosition = position
      displacedDuration = itemDuration
    }
    position = Double(first.startPositionTicks ?? 0) / ReceiverProtocol.ticksPerSecond
    itemDuration = 0
    sentAwaitsStatus = true
    publishState()
    delegate?.engine(self, didUpdateProgress: position, duration: itemDuration, cacheSeconds: 0)
    dropReload()
    endSkip()
    // Another send carries the cap of its own envelope.
    dropQueuedReload()
    endWait(false)
    // The rest of the list waits under the load's own id, ahead of what is enqueued while the load is on its way,
    // and goes once the receiver took the load: before, the receiver could put it in the queue it replaces.
    if !later.isEmpty {
      var rest = Enqueue(generation: generation, binding: boundSessionId, windows: Self.windows(of: later), waiting: true)
      rest.untilLoaded = true
      enqueues[hold] = rest
    }
    // The media on the TV now, read at the send: a status of its play session is never this load.
    let previousPlaySession = ours?.playSessionId
    let settled: (CastLoadResult) -> Void = later.isEmpty ? completion : { [weak self] result in
      guard let self else { return completion(result) }
      switch result {
      case .settled(.loaded):
        self.releaseRest(hold)
      case .settled(.timedOut), .settled(.superseded):
        // The receiver can still take it: the rest waits for a status of the load's item. Replaced, it goes with the
        // enqueues before the newer load once the channel took that one, and stays if it refuses it.
        self.enqueues[hold]?.lateLoad = ReceiverLoadTracker(request: first, previousPlaySessionId: previousPlaySession)
      default:
        self.dropRest(hold)
      }
      completion(result)
    }
    let load = PendingLoad(tracker: ReceiverLoadTracker(request: first, previousPlaySessionId: previousPlaySession), completion: settled)
    let previous = pendingLoad
    // The new load is pending before the old one settles, so loading never blinks off between them.
    pendingLoad = load
    failedLoadLeft = false
    if let previous, let outcome = previous.tracker.supersede() { settleLoad(previous, outcome) }
    load.cancelTimer = deliver(CastEngineConstants.loadTimeoutMs) { [weak self] in
      guard let self, self.pendingLoad === load, let outcome = load.tracker.timeOut() else { return }
      self.settleLoad(load, outcome)
    }
    // A handler of the superseded load cast again: this load never goes out, and shows no loading.
    if pendingLoad === load { setLoading(true) }
    // A handler of the superseded load, or of the loading, cast again: this load is no longer the one
    // asked, and the receiver must not get it after the newer one.
    guard pendingLoad === load else {
      load.cancelTimer()
      refused(generation)
      return
    }
    notifyState()
    sendMessage(
      "PlayNow", message,
      sent: { [weak self] in
        guard let self else { return }
        self.replaced[generation] = nil
        if let hold = self.loads.removeValue(forKey: generation) {
          // The load's own rest, under `hold`, stays: it goes once the receiver took the load.
          self.enqueues = self.enqueues.filter { $0.key >= hold }
          self.resumeEnqueues()
        }
        self.busClaimed = true
      }
    ) { [weak self] error in
      guard let self else { return }
      self.refused(generation)
      guard self.pendingLoad === load else { return }
      load.cancelTimer()
      self.pendingLoad = nil
      self.failedLoadLeft = true
      self.setLoading(self.isBuffering())
      self.notifyState()
      load.completion(.notSent(error))
      self.afterStreamSettled()
    }
  }

  // Never sent: the receiver keeps its queue, under its server. A newer load replaced this one's queue,
  // which the receiver never took: what this one replaced is what that one goes back to.
  // The enqueues it held go on in the queue given back, under the generation the engine is at.
  private func refused(_ generation: Int) {
    // Its rest was for the queue the receiver never took.
    if let hold = loads.removeValue(forKey: generation), enqueues[hold]?.untilLoaded == true { enqueues[hold] = nil }
    guard let previous = replaced.removeValue(forKey: generation) else { return }
    for (newer, state) in replaced where state.held == generation { replaced[newer] = previous }
    if heldGeneration == generation {
      server = previous.server
      queue = previous.items
      playingIndex = previous.playingIndex
      heldGeneration = previous.held
      for id in enqueues.keys { enqueues[id]?.generation = queueGeneration }
    }
    resumeEnqueues()
  }

  /// The part of `request` one PlayNow carries, the window holding its start, and the ids that come after it.
  private static func firstWindow(_ request: ReceiverPlayRequest) -> (ReceiverPlayRequest, [String]) {
    guard request.items.count > CastEngineConstants.maxQueueItems else { return (request, []) }
    let selected = max(0, min(request.startIndex ?? 0, request.items.count - 1))
    let window = ReceiverProtocol.queueWindow(request.items, selectedIndex: selected, maxItems: CastEngineConstants.maxQueueItems)
    let end = selected - window.startIndex + window.items.count
    var first = request
    first.items = window.items
    first.startIndex = window.startIndex > 0 ? window.startIndex : nil
    return (first, request.items.dropFirst(end).compactMap(\.id))
  }

  /// The item again where it is, with the tracks it plays.
  func reloadCurrentItem() {
    onMain()
    reloadCurrent()
  }

  /// The item again where it is, under `server`: how a quality change applies the envelope's new cap. A subtitle the
  /// receiver did not load (one the server just downloaded) goes with it, checked at once, and with it the audio the
  /// receiver plays under the index the server gives it now.
  func reloadCurrentItem(
    server: ReceiverServer, subtitleStreamIndex: Int? = nil, audioStreamIndex: Int? = nil,
    completion: @escaping (CastLoadResult) -> Void = { _ in }
  ) {
    onMain()
    if reload != nil || pendingLoad != nil || receiverStarting() {
      let queued = queuedReload
      if let index = subtitleStreamIndex {
        queued?.subtitle?.settle(.superseded)
        var next = QueuedReload(server: queued?.server ?? server, completion: queued?.completion ?? { _ in })
        next.namesCap = queued?.namesCap ?? false
        next.subtitle = queuedSubtitle(index, audio: audioStreamIndex, completion: completion)
        queuedReload = next
      } else {
        // The last quality asked goes, a subtitle waiting with it.
        queued?.completion(.settled(.superseded))
        var next = QueuedReload(server: server, completion: completion)
        next.subtitle = queued?.subtitle
        queuedReload = next
      }
      return
    }
    guard let index = subtitleStreamIndex else {
      reloadCurrent(completion: completion, giveCapBack: claimCap(server))
      return
    }
    // A subtitle reload names no cap: the TV keeps the one the last load or reload named.
    var next = server
    next.maxBitrate = server.maxBitrate ?? self.server.maxBitrate
    self.server = next
    reloadWithSubtitle(index, audio: audioStreamIndex, completion: completion)
  }

  // The caller waits on it, the subtitle sheet showing its download in progress: a receiver that does not play within a
  // load's time answers it, a quality waiting with it left to go.
  private func queuedSubtitle(
    _ index: Int, audio: Int?, completion: @escaping (CastLoadResult) -> Void
  ) -> QueuedSubtitle {
    let subtitle = QueuedSubtitle(index: index, audio: audio, itemId: ours?.itemId, completion: completion)
    subtitle.cancelTimer = deliver(CastEngineConstants.loadTimeoutMs) { [weak self] in
      guard let self, var queued = self.queuedReload, queued.subtitle === subtitle else { return }
      queued.subtitle = nil
      self.queuedReload = queued.namesCap ? queued : nil
      subtitle.settle(.timedOut)
    }
    return subtitle
  }

  /// The item again where it is with a subtitle the receiver did not load, checked at once. The server numbered its
  /// streams again with that file first: `audio` is the receiver's track under its new index, checked at once too.
  private func reloadWithSubtitle(
    _ index: Int, audio named: Int?, completion: @escaping (CastLoadResult) -> Void,
    giveCapBack: @escaping () -> Void = {}
  ) {
    guard let data = loadedItem() else {
      giveCapBack()
      return completion(.notSent(Self.nothingLoadedError))
    }
    let previous = chosenSubtitle
    let previousAudio = chosenAudio
    // The reload's play session would drop a pick waiting for the receiver: this subtitle is the one asked.
    subtitleOnceLoaded = nil
    chosenSubtitle = index
    if let named { chosenAudio = named }
    publishState()
    let audio = read { $0.audio }
    playAgain(
      data, audio: audio >= 0 ? audio : nil, subtitle: index, completion: completion, releaseCap: giveCapBack,
      undo: { [weak self] in
        giveCapBack()
        guard let self else { return }
        if self.chosenSubtitle == index { self.chosenSubtitle = previous }
        if let named, self.chosenAudio == named { self.chosenAudio = previousAudio }
      })
  }

  private func reloadCurrent(
    completion: @escaping (CastLoadResult) -> Void = { _ in }, giveCapBack: @escaping () -> Void = {}
  ) {
    guard let data = loadedItem() else {
      giveCapBack()
      return completion(.notSent(Self.nothingLoadedError))
    }
    let state = read { $0 }
    // A subtitle waiting for the receiver to play goes with the reload, the new stream loads it.
    let waiting = subtitleOnceLoaded
    subtitleOnceLoaded = nil
    let audio = state.audio >= 0 ? state.audio : nil
    playAgain(
      data, audio: audio, subtitle: waiting?.index ?? state.subtitle, completion: completion, releaseCap: giveCapBack
    ) { [weak self] in
      giveCapBack()
      guard let self, let waiting, self.chosenSubtitle == waiting.index else { return }
      self.chosenSubtitle = waiting.previous
    }
  }

  // `next` for a quality reload; what it returns puts the cap the receiver plays back, the account in use kept.
  private func claimCap(_ next: ReceiverServer) -> () -> Void {
    let playedCap = server.maxBitrate
    let owner = NSObject()
    capOwner = owner
    server = next
    return { [weak self] in
      guard let self, self.capOwner === owner else { return }
      self.capOwner = nil
      self.server.maxBitrate = playedCap
    }
  }

  private func afterStreamSettled() {
    guard queuedReload != nil else { return }
    _ = deliver(0) { [weak self] in self?.sendQueuedReload() }
  }

  private func sendQueuedReload() {
    // Another one on its way since, or a stream not playing yet: the pick waits for a status past it.
    guard let queued = queuedReload, reload == nil, pendingLoad == nil, playerState != State.loading,
      !receiverStarting()
    else { return }
    queuedReload = nil
    var subtitle = queued.subtitle
    subtitle?.cancelTimer()
    // The TV went on to another item, where that index names another track: only a quality goes.
    if let waiting = subtitle, let loaded = loadedItem(), loaded.itemId != waiting.itemId {
      waiting.settle(.superseded)
      guard queued.namesCap else { return }
      subtitle = nil
    }
    let giveCapBack: () -> Void
    if queued.namesCap {
      giveCapBack = claimCap(queued.server)
    } else {
      // A subtitle alone names no cap: the TV keeps the one the last load or reload named.
      var next = queued.server
      next.maxBitrate = queued.server.maxBitrate ?? server.maxBitrate
      server = next
      giveCapBack = {}
    }
    guard let subtitle else {
      return reloadCurrent(completion: queued.completion, giveCapBack: giveCapBack)
    }
    reloadWithSubtitle(
      subtitle.index, audio: subtitle.audio,
      completion: { result in
        queued.completion(result)
        subtitle.completion(result)
      }, giveCapBack: giveCapBack)
  }

  // A load, a detach or a destroy drops the reload on its way: it settles as superseded, its undo left alone, as what
  // replaces it owns the tracks now. Its caller waits on it, a subtitle download before it says applied or failed.
  private func dropReload() {
    guard let dropped = reload else { return }
    dropped.cancelTimer()
    reload = nil
    dropped.completion(.settled(.superseded))
  }

  private func dropQueuedReload() {
    guard let queued = queuedReload else { return }
    queuedReload = nil
    queued.completion(.settled(.superseded))
    queued.subtitle?.settle(.superseded)
  }

  private func settleLoad(_ load: PendingLoad, _ outcome: ReceiverLoadOutcome) {
    log("load settled \(outcome.wireName)")
    load.cancelTimer()
    if pendingLoad === load { pendingLoad = nil }
    // Refused or never started: the stop or the end the TV still shows is from before the send (an item it held).
    switch outcome {
    case .failed, .timedOut: failedLoadLeft = true
    case .loaded, .superseded: break
    }
    setLoading(isBuffering())
    notifyState()
    load.completion(.settled(outcome))
    afterStreamSettled()
  }

  // MARK: - Transport

  func play() {
    onMain()
    if let stopped = stoppedItem() {
      intendedPlayState = true
      playStopped(stopped)
      return
    }
    guard let media else { return }
    intendedPlayState = true
    media.play()
  }

  // A stop from the TV leaves an idle status that still carries the media, with no media session left
  // to resume: the item plays again where it stopped, or from its start once it ended.
  private func playStopped(_ data: ReceiverCustomData) {
    if idleReason == Reason.finished {
      position = 0
      displacedPosition = 0
    }
    // Played again: what ended is not the end.
    endWait(false)
    let state = read { $0 }
    playAgain(data, audio: state.audio >= 0 ? state.audio : nil, subtitle: state.subtitle)
  }

  func pause() {
    onMain()
    guard let media else { return }
    intendedPlayState = false
    media.pause()
  }

  func seekTo(position: Double, exact: Bool) {
    onMain()
    // While the item sent shows and the TV plays the one before, a place is the sent one's: not sought in the other,
    // and the screen goes back to where it was. The start is the same in both.
    if sentAwaitsStatus, position != 0 {
      delegate?.engine(self, didUpdateProgress: self.position, duration: itemDuration, cacheSeconds: 0)
      return
    }
    seek(position)
  }

  func seekBy(offset: Double) {
    onMain()
    seek(tvPosition + offset)
  }

  // The system's requests (lock screen, Control Center) go to the host, which keeps its own
  // position bookkeeping and seeks like every other seek.
  func requestSeek(to position: Double) {
    delegate?.engine(self, requestsSeekTo: position)
  }

  func requestSeek(by offset: Double) {
    delegate?.engine(self, requestsSeekBy: offset)
  }

  func requestPlaying(_ playing: Bool) {
    delegate?.engine(self, requestsPlaying: playing)
  }

  private func seek(_ seconds: Double) {
    // A load on its way replaces the item: a seek would reach the old one.
    guard pendingLoad == nil, let port = media else { return }
    let data = ours
    // Nothing loaded, stopped, or live: a Seek by reload would restart a stopped item.
    guard hasMedia, playerState != State.idle, data?.canSeek != false else { return }
    let target = tvDuration > 0 ? min(max(seconds, 0), tvDuration) : max(seconds, 0)
    guard let data, data.canClientSeek == false else {
      log("seek \(target) path=media")
      // The receiver's answer is the place now, not the target a reload started at.
      reloadStarting = false
      port.seek(to: target) { [weak self] succeeded in
        guard let self, !succeeded else { return }
        self.delegate?.engine(self, didUpdateProgress: self.position, duration: self.itemDuration, cacheSeconds: 0)
      }
      return
    }
    // The receiver cannot seek in this stream (transcoded music, live TV): Seek reloads it there.
    log("seek \(target) path=bus")
    startReload(target: target, data: data) { failed in self.send("Seek", ["position": target], failed: failed) }
  }

  func setSpeed(speed: Double) {}

  // The receiver announces no PLAYBACK_RATE.
  func getSpeed() -> Double { 1 }

  func setMute(_ muted: Bool) {
    onMain()
    session?.setMute(muted)
  }

  func isPaused() -> Bool { read { $0.paused } }

  func getCurrentPosition() -> Double { read { $0.position } }

  func getDuration() -> Double { read { $0.duration } }

  // The lock screen is a later step.
  func setNowPlayingMetadata(_ metadata: [String: String], artworkHeaders: [String: String]?) {}
  func setSkipIntervals(forward: Double, backward: Double) {}

  // MARK: - Tracks: the ids are Jellyfin MediaStream indexes, the menus come from JS

  func getSubtitleTracks(completion: @escaping ([[String: Any]]) -> Void) { completion([]) }

  func setSubtitleTrack(_ trackId: Int) {
    onMain()
    selectSubtitle(trackId)
  }

  func disableSubtitles() {
    onMain()
    selectSubtitle(-1)
  }

  func getCurrentSubtitleTrack(completion: @escaping (Int) -> Void) { completion(read { $0.subtitle }) }

  // No receiver command takes a URL.
  func addSubtitleFile(url: String, select: Bool) {}

  func getAudioTracks(completion: @escaping ([[String: Any]]) -> Void) { completion([]) }

  func setAudioTrack(_ trackId: Int) {
    onMain()
    guard let data = loadedItem() else { return }
    let previous = chosenAudio
    chosenAudio = trackId
    publishState()
    let undo = { [weak self] in
      guard let self, self.chosenAudio == trackId else { return }
      self.chosenAudio = previous
    }
    // The new play session plays what its own load named: a subtitle picked while the receiver starts would be lost
    // with the session this change ends, so the item plays again with both.
    if let waiting = subtitleOnceLoaded {
      subtitleOnceLoaded = nil
      playAgain(data, audio: trackId, subtitle: waiting.index, undo: { [weak self] in
        undo()
        guard let self, self.chosenSubtitle == waiting.index else { return }
        self.chosenSubtitle = waiting.previous
      })
      return
    }
    // The receiver always reloads for an audio change, under a new play session.
    startReload(target: tvPosition, data: data, undo: undo) { failed in
      self.send("SetAudioStreamIndex", ["index": trackId], failed: failed)
    }
  }

  func getCurrentAudioTrack(completion: @escaping (Int) -> Void) { completion(read { $0.audio }) }

  private func selectSubtitle(_ index: Int) {
    guard let data = loadedItem() else { return }
    // A later pick while the receiver still loads replaces the one waiting; a failure goes back to before both.
    let previous = subtitleOnceLoaded.map { $0.previous } ?? chosenSubtitle
    chosenSubtitle = index
    publishState()
    if receiverStarting() {
      subtitleOnceLoaded = SubtitleOnceLoaded(index: index, previous: previous)
      notifyState()
      return
    }
    subtitleOnceLoaded = nil
    sendSubtitle(data, index: index, previous: previous)
  }

  private func sendSubtitle(_ data: ReceiverCustomData, index: Int, previous: Int?) {
    let undo = { [weak self] in
      guard let self, self.chosenSubtitle == index else { return }
      self.chosenSubtitle = previous
    }
    if index >= 0, media?.status?.hasTextTracks != true {
      // No text track loaded, or no status to tell: the receiver would name the index in its reports
      // and show nothing, so the item plays again where it is with that subtitle.
      let audio = read { $0.audio }
      playAgain(data, audio: audio >= 0 ? audio : nil, subtitle: index, undo: undo)
      return
    }
    awaitSubtitleReport(index)
    notifyState()
    send("SetSubtitleStreamIndex", ["index": index]) { [weak self] error in
      guard let self else { return }
      if self.subtitleAsked?.index == index { self.endSubtitleAsk() }
      undo()
      self.publishState()
      self.notifyState()
      self.delegate?.engine(self, didFailWithError: error)
    }
  }

  private func awaitSubtitleReport(_ index: Int) {
    endSubtitleAsk()
    let asked = SubtitleAsked(index: index)
    subtitleAsked = asked
    timeSubtitleAsk()
  }

  // Only a TV that plays reports again: paused or stalled, the last report heard can be the one its own mute sent before
  // it took the subtitle, so the wait starts over once it plays.
  private func timeSubtitleAsk() {
    guard let asked = subtitleAsked else { return }
    asked.cancelTimer()
    guard playerState == State.playing else { return }
    asked.cancelTimer = deliver(CastEngineConstants.subtitleReportWaitMs) { [weak self] in
      guard let self, self.subtitleAsked === asked else { return }
      self.subtitleAsked = nil
      guard asked.heardAnother else { return }
      self.chosenSubtitle = asked.latest
      self.publishState()
      self.notifyState()
    }
  }

  private func endSubtitleAsk() {
    subtitleAsked?.cancelTimer()
    subtitleAsked = nil
  }

  private func hearSubtitle(_ reported: Int?) {
    guard let asked = subtitleAsked else {
      chosenSubtitle = reported
      return
    }
    if (reported ?? -1) == asked.index {
      endSubtitleAsk()
    } else {
      asked.heardAnother = true
      asked.latest = reported
    }
  }

  // PlayNow replaces the receiver's queue: the one this engine cast goes again from the item the
  // receiver plays, in the window that fits one message, or that item alone when the queue is
  // someone else's.
  private func playAgain(
    _ data: ReceiverCustomData, audio: Int?, subtitle: Int?,
    completion: @escaping (CastLoadResult) -> Void = { _ in }, releaseCap: @escaping () -> Void = {},
    undo: @escaping () -> Void = {}
  ) {
    let index = queue.indices.contains(playingIndex) && queue[playingIndex].id == data.itemId
      ? playingIndex : queue.firstIndex { $0.id == data.itemId }
    // The windows of the enqueues on their way go out before this PlayNow, which drops them: they go
    // again after the queue, as does the tail of a replay before this one.
    // Those a load on its way holds were for the queue it replaced.
    let unsent = index == nil ? [] : enqueues.keys.sorted().filter { !isHeldByALoad($0) }.flatMap { id in
      enqueues[id].map { $0.taken + $0.windows.joined() } ?? []
    }
    let items = index == nil ? [ReceiverItem(id: data.itemId)] : queue + unsent.map { ReceiverItem(id: $0) }
    let window = ReceiverProtocol.queueWindow(items, selectedIndex: index ?? 0, maxItems: CastEngineConstants.maxQueueItems)
    // A start offset the receiver reported can put the position past what ticks hold.
    guard let startPositionTicks = Int64(exactly: (tvPosition * ReceiverProtocol.ticksPerSecond).rounded()) else {
      undo()
      publishState()
      delegate?.engine(self, didFailWithError: Self.positionError)
      return
    }
    let request = ReceiverPlayRequest(
      items: window.items,
      startIndex: window.startIndex > 0 ? window.startIndex : nil,
      startPositionTicks: startPositionTicks,
      mediaSourceId: data.mediaSourceId,
      audioStreamIndex: audio,
      subtitleStreamIndex: subtitle,
      liveStreamId: data.liveStreamId
    )
    // This PlayNow replaces the one on its way whole, its cap with it: a quality pick that one claimed goes back before
    // the message is built. A Seek or a track message leaves that PlayNow to the receiver, under its cap.
    reload?.releaseCap()
    guard let message = try? ReceiverProtocol.playNow(server: server, request: request) else {
      return completion(.notSent(Self.unencodableError))
    }
    // Once the receiver took it, the window is its whole queue: the engine's queue is that window, and
    // the items after it go again a window at a time.
    let generation = queueGeneration
    let tail = index.map { Array(items.dropFirst($0 - window.startIndex + window.items.count)).compactMap(\.id) } ?? []
    // Until the channel settles this PlayNow, it holds the enqueues on their way, their windows being its own.
    enqueueCount += 1
    let replay = enqueueCount
    if index != nil { replays.insert(replay) }
    startReload(target: tvPosition, data: data, undo: undo, completion: completion, releaseCap: releaseCap) { failed in
      self.sendMessage(
        "PlayNow", message,
        sent: { [weak self] in
          guard let self else { return }
          if index == nil {
            // That item alone is the receiver's queue: a list sent before it is gone, its rest with it.
            self.enqueues.filter { $0.value.untilLoaded && $0.key < replay }.keys.sorted().forEach { self.dropRest($0) }
            return
          }
          guard generation == self.queueGeneration, self.replays.contains(replay) else { return }
          // Taken: the receiver's queue is this window, an older replay is past, and the enqueues asked
          // before this one go in its tail, itself held while a newer replay is on its way.
          self.replays = self.replays.filter { $0 > replay }
          self.enqueues = self.enqueues.filter { $0.key > replay }
          self.queue = window.items
          self.playingIndex = window.startIndex
          self.enqueues[replay] = Enqueue(generation: generation, binding: self.boundSessionId, windows: Self.windows(of: tail), waiting: true)
          self.resumeEnqueues()
        },
        failed: { [weak self] error in
          // Refused: the receiver keeps the windows taken before it, and the enqueues go on.
          if self?.replays.remove(replay) != nil { self?.resumeEnqueues() }
          failed(error)
        }
      )
    }
  }

  // Local-only processing: the receiver has no such controls.
  func setAudioDelay(_ seconds: Double) {}
  func setVolumeBoost(_ percent: Int) {}
  func setDialogueBoost(_ enabled: Bool) {}
  func setMonoDownmix(_ enabled: Bool) {}

  // MARK: - Queue face

  // The queue lives on the receiver, which the sender does not see; it announces no QUEUE_NEXT, so
  // the bus carries these.

  func skipToNext() {
    onMain()
    if let data = loadedItem() { skip("NextTrack", from: data) }
  }

  // The receiver never goes back to the start of the item it plays: past the chrome's threshold, the
  // engine seeks there instead, when the item can seek.
  func skipToPrevious() {
    onMain()
    guard let data = loadedItem() else { return }
    if tvPosition > PlayerConstants.chapterRestartThreshold, data.canSeek != false {
      seek(0)
    } else {
      skip("PreviousTrack", from: data)
    }
  }

  private func skip(_ command: String, from data: ReceiverCustomData) {
    endSkip()
    let skip = PendingSkip(fromItemId: data.itemId, fromPlaySession: data.playSessionId)
    pendingSkip = skip
    skip.cancelTimer = deliver(CastEngineConstants.loadTimeoutMs) { [weak self] in
      guard let self, self.pendingSkip === skip else { return }
      self.pendingSkip = nil
      self.notifyState()
    }
    // A load on its way from now: said as it goes, not at the receiver's next status.
    notifyState()
    send(command, [:]) { [weak self] error in
      guard let self else { return }
      if self.pendingSkip === skip {
        self.endSkip()
        self.notifyState()
      }
      self.reportFailure(error)
    }
  }

  private func endSkip() {
    pendingSkip?.cancelTimer()
    pendingSkip = nil
  }

  // A Cast message holds 64 KB: the items go a window at a time, once the windows asked before them went.
  func enqueue(itemIds: [String]) {
    onMain()
    guard session != nil else { return }
    enqueueCount += 1
    enqueues[enqueueCount] = Enqueue(generation: queueGeneration, binding: boundSessionId, windows: Self.windows(of: itemIds), waiting: true)
    resumeEnqueues()
  }

  private static func windows(of itemIds: [String]) -> [[String]] {
    stride(from: 0, to: itemIds.count, by: CastEngineConstants.maxQueueItems).map { start in
      Array(itemIds[start..<min(start + CastEngineConstants.maxQueueItems, itemIds.count)])
    }
  }

  // Each window once the channel took the one before: the queue then holds them in the order the
  // receiver does, a window refused ends the enqueue with no gap, and so does the end of the binding
  // it was sent on: the rest was for that receiver.
  // A replay holds it: a window taken waits for the replay, which carries the rest once the receiver
  // takes it, and lets the enqueue go on otherwise. A load holds it the same way: taken, its PlayNow
  // replaced the queue the rest was for, and the enqueue ends.
  private func sendWindow(_ id: Int) {
    guard let window = enqueues[id]?.windows.first else {
      enqueues[id] = nil
      resumeEnqueues()
      return
    }
    sendMessage(
      "PlayLast", ReceiverProtocol.playLast(server: server, itemIds: window),
      sent: { [weak self] in
        guard let self, var entry = self.enqueues[id] else { return }
        guard self.isCurrent(entry) || self.isHeld(id) else {
          self.enqueues[id] = nil
          self.resumeEnqueues()
          return
        }
        entry.windows.removeFirst()
        if self.isHeld(id) {
          entry.waiting = true
          entry.taken = window
          self.enqueues[id] = entry
          return
        }
        self.enqueues[id] = entry
        self.queue += window.map { ReceiverItem(id: $0) }
        self.notifyState()
        self.sendWindow(id)
      },
      failed: { [weak self] error in
        // Ended meanwhile: a taken replay sent it again, or a load or the binding's end dropped what it was for.
        guard let self, var entry = self.enqueues[id] else { return }
        if self.isHeld(id) {
          // The replay or the load settles it: taken, the window went again or its queue was replaced;
          // refused, the enqueue ends on this error.
          entry.error = error
          entry.waiting = true
          self.enqueues[id] = entry
          return
        }
        self.enqueues[id] = nil
        self.reportFailure(error)
        self.resumeEnqueues()
      }
    )
  }

  // One enqueue at a time, in the order asked, so the receiver queues them in that order: the first one
  // goes on once nothing holds it, from the window taken meanwhile, and after a replay on its way, whose
  // tail goes before it.
  private func resumeEnqueues() {
    for id in enqueues.keys.sorted() {
      guard var entry = enqueues[id] else { continue }
      guard entry.waiting, !isHeld(id), !replays.contains(where: { $0 < id }) else { return }
      guard entry.error == nil, isCurrent(entry) else {
        enqueues[id] = nil
        if let error = entry.error { reportFailure(error) }
        continue
      }
      if entry.untilLoaded { return }
      queue += entry.taken.map { ReceiverItem(id: $0) }
      entry.waiting = false
      entry.taken = []
      enqueues[id] = entry
      sendWindow(id)
      return
    }
  }

  // The receiver took the load: its rest goes, then what was enqueued since.
  private func releaseRest(_ hold: Int) {
    enqueues[hold]?.untilLoaded = false
    resumeEnqueues()
  }

  // The load played nothing: its rest goes nowhere, and what was enqueued since goes on.
  private func dropRest(_ hold: Int) {
    if enqueues[hold]?.untilLoaded == true { enqueues[hold] = nil }
    resumeEnqueues()
  }

  private func isHeld(_ id: Int) -> Bool { replays.contains { $0 > id } || isHeldByALoad(id) }

  private func isHeldByALoad(_ id: Int) -> Bool { loads.values.contains { $0 > id } }

  private func isCurrent(_ entry: Enqueue) -> Bool {
    entry.generation == queueGeneration && session != nil && boundSessionId == entry.binding
  }

  var currentItemId: String? { read { $0.itemId } }

  // Read on the main thread, as phase is.
  var foreign: Bool { hasMedia && ours?.itemId == nil }
  var mediaTitle: String? { title }
  var mediaImageUrl: String? { imageUrl }
  var playMethod: String? { ours?.playMethod }

  // The receiver plays at 1x: it takes no playback rate.
  var canChangeSpeed: Bool { false }

  // Read on the main thread, where the callbacks that change these run.
  var phase: RemotePhase {
    ReceiverProtocol.phase(
      hasMedia: hasMedia || keptStopped, playerState: playerState, idleReason: idleReason ?? Reason.none,
      loadPending: pendingLoad != nil || reload != nil || pendingSkip != nil, waitingForNext: cancelEndWait != nil, hasQueue: !queue.isEmpty
    )
  }

  var stopRequested: Bool { receiverStopped && stopWaitStarted && stopHold == nil }

  private var receiverStopped: Bool { (phase == .stopped || phase == .none) && idleReason == Reason.cancelled }

  var afterFailedLoad: Bool { failedLoadLeft }

  var reconnecting: Bool { suspended }

  // One entry per queued item, so `playingIndex` addresses it: an item without an id stays as "".
  var queueItemIds: [String] { queue.map { $0.id ?? "" } }

  var targetVolume: Double? { read { $0.volume } }

  func setTargetVolume(_ level: Double) {
    onMain()
    session?.setVolume(min(max(level, 0), 1))
  }

  // MARK: - What the receiver reports

  fileprivate func onStatus(from port: CastMediaPort) {
    guard port === media else { return }
    guard let status = port.status, status.hasMedia else {
      // The SDK forgets the status a moment after it reported a finished item (the bench, 17/11, within the
      // second): the end, or the wait for the next item, stays, and the next episode card with it.
      if port.status == nil, playerState == State.idle, idleReason == Reason.finished { return }
      let finished = port.status?.playerState == State.idle && port.status?.idleReason == Reason.finished
      if finished, !(playerState == State.idle && idleReason == Reason.finished) { endWait(true) }
      let wasError = playerState == State.idle && idleReason == Reason.error
      if keepsStopped(port.status) {
        // A stop held already stays said; one held while it waits goes on waiting.
        let sure = port.status?.idleReason == Reason.cancelled || (keptStopped && stopConfirm == nil)
        holdStopped(sure: sure)
        // Held as stopped, nothing loaded all the same: a pick waiting for the stream is answered too.
        sendQueuedReload()
        return
      }
      if hasMedia { log("media dropped on \(port.status.map { "\($0.playerState) \($0.idleReason)" } ?? "no status")") }
      clearMedia(port.status?.playerState ?? State.idle)
      idleReason = port.status?.idleReason
      // The SDK drops the media from the status the receiver stops on: its error is said all the same.
      if port.status?.playerState == State.idle, idleReason == Reason.error, !wasError {
        log("stopped on an error without media")
        delegate?.engine(self, didFailWithError: Self.playbackError)
      }
      notifyState()
      // Nothing loaded: a pick waiting for the stream is answered now (nothing sent), no status would. One
      // waiting for a reload on its way keeps waiting.
      sendQueuedReload()
      return
    }
    // Media back: a stop held while our item buffered was a stream starting again.
    cancelStopConfirm()
    let data = status.customData.map(ReceiverProtocol.parseCustomData)
    // The skip's load reported: what follows is the TV's own.
    if let skip = pendingSkip, data?.itemId != skip.fromItemId || data?.playSessionId != skip.fromPlaySession { endSkip() }
    // The receiver moved to another item (a skip, the queue going on, another sender): a reload of the
    // old one never settles on its statuses, and held the position for thirty seconds.
    if let pending = reload, let itemId = data?.itemId, itemId != pending.itemId {
      settleReload(pending, .superseded, recompute: false, publish: false)
    }
    // Until a load settles, its start is the place: a status of what played before is not the queue moving.
    // A new play session after an end is the queue going on, to the next copy of an item queued twice.
    let wentOn = cancelEndWait != nil && data?.playSessionId != nil && data?.playSessionId != playSessionId
    if pendingLoad == nil { followQueue(data?.itemId, wentOn: wentOn) }
    // Settled at the end, once this status is the engine's: the host acts on the result from it.
    let load = pendingLoad
    let loadOutcome = load?.tracker.onMediaStatus(customData: data, playerState: status.playerState)
    let lateLoaded = enqueues.filter {
      if case .loaded? = $0.value.lateLoad?.onMediaStatus(customData: data, playerState: status.playerState) { return true }
      return false
    }
    var reloadOutcome: ReceiverLoadOutcome?
    if let pending = reload, let outcome = pending.tracker.onMediaStatus(customData: data, playerState: status.playerState) {
      reloadOutcome = outcome
      settleReload(pending, outcome, recompute: false, publish: false)
    }
    if let playSession = data?.playSessionId {
      var ownLoad = false
      if case .loaded? = loadOutcome { ownLoad = true }
      if case .loaded? = reloadOutcome { ownLoad = true }
      let ownQueueWentOn = wentOn && ownPlaySession != nil && finishedPlaySession == ownPlaySession
        && queue.indices.contains(playingIndex) && queue[playingIndex].id == data?.itemId
      if ownLoad || ownQueueWentOn { ownPlaySession = playSession }
    }
    let newPlaySession = data?.playSessionId != playSessionId
    if newPlaySession {
      playSessionId = data?.playSessionId
      chosenAudio = nil
      chosenSubtitle = nil
      // That session plays what its own load named.
      subtitleOnceLoaded = nil
      endSubtitleAsk()
      sessionPlayed = false
      reloadStarting = false
      // The next item: what ended was not the end.
      if data?.playSessionId != nil { endWait(false) }
    }
    if case .loaded? = reloadOutcome { reloadStarting = true }
    if status.playerState == State.playing || status.playerState == State.paused {
      sessionPlayed = true
      reloadStarting = false
    }
    ours = data
    hasMedia = true
    sentAwaitsStatus = false
    title = status.title
    imageUrl = status.imageUrl
    itemDuration = Self.duration(of: data, streamDuration: status.streamDuration)
    if !holdsPosition(status.playerState) { position = currentPosition(of: status, port: port, data: data) }
    if newPlaySession || status.playerState != playerState {
      let canClientSeek = data?.canClientSeek.map { "\($0)" } ?? "nil"
      log("status \(status.playerState) playSession=\(data?.playSessionId ?? "nil") playMethod=\(data?.playMethod ?? "nil") canClientSeek=\(canClientSeek)")
    }
    reportState(status.playerState, reason: status.idleReason, data: data)
    // A load on its way carries the envelope of its own server: the reclaim waits for it to settle.
    if reclaimPending, pendingLoad == nil, let playSession = data?.playSessionId, playSession == ownPlaySession {
      reclaimPending = false
      let binding = boundSessionId
      // Not taken: nothing was reclaimed, and the next status of that playback tries again.
      send("SetVolume", [:]) { [weak self] _ in
        guard let self, self.session != nil, self.boundSessionId == binding else { return }
        self.reclaimPending = true
      }
    }
    publishState()
    delegate?.engine(self, didUpdateProgress: position, duration: itemDuration, cacheSeconds: 0)
    if cancelTick == nil { scheduleTick() }
    if let load, let loadOutcome { settleLoad(load, loadOutcome) }
    lateLoaded.keys.sorted().forEach { releaseRest($0) }
    // A reload that goes now takes the subtitle waiting with it.
    sendQueuedReload()
    if let waiting = subtitleOnceLoaded, !receiverStarting() {
      subtitleOnceLoaded = nil
      // Stopped, or replaced by a load on its way: nothing takes the command.
      if let item = loadedItem() { sendSubtitle(item, index: waiting.index, previous: waiting.previous) }
    }
    notifyState()
  }

  // The position stays on its target through a reload until the receiver plays its stream, and where it was on an
  // idle status: Android's SDK reports the stream at 0 once the receiver stopped (Task 14, run 12), and the status
  // that interrupts a stream for another of the same item carries the old customData with the new stream's time.
  private func holdsPosition(_ state: String) -> Bool { reload != nil || reloadStarting || state == State.idle }

  // The receiver starts the stream of its play session: loading, or buffering before it has played.
  private func receiverStarting() -> Bool {
    hasMedia && playerState != State.idle && (playerState == State.loading || !sessionPlayed)
  }

  private func scheduleTick() {
    cancelTick = deliver(CastEngineConstants.progressIntervalMs) { [weak self] in
      self?.cancelTick = nil
      self?.tick()
    }
  }

  // No progress listener on iOS: the engine reads the media channel every second while it has media.
  private func tick() {
    guard hasMedia, let port = media, let status = port.status, status.hasMedia else { return }
    // A load on its way, or one with no status since: the media still there is the item before, the position stays
    // where the load was sent.
    if !holdsPosition(playerState) {
      let played = currentPosition(of: status, port: port, data: ours)
      if sentAwaitsStatus { displacedPosition = played } else if pendingLoad == nil { position = played }
    }
    publishState()
    delegate?.engine(self, didUpdateProgress: position, duration: itemDuration, cacheSeconds: 0)
    scheduleTick()
  }

  private func stopTicking() {
    cancelTick?()
    cancelTick = nil
  }

  // The SDK extrapolates the approximate position while playing only: otherwise the status has it.
  private func currentPosition(of status: CastMediaSnapshot, port: CastMediaPort, data: ReceiverCustomData?) -> Double {
    let currentTime = status.playerState == State.playing ? port.approximatePosition : status.streamPosition
    return ReceiverProtocol.positionInItem(currentTime: currentTime, customData: data ?? ReceiverCustomData())
  }

  fileprivate func onBusMessage(_ message: ReceiverMessage) {
    if let state = Self.playState(of: message) {
      if let value = state["AudioStreamIndex"] { chosenAudio = (value as? NSNumber)?.intValue }
      // While a pick waits, the receiver still reports the subtitle its load named, and during a reload the one of the
      // stream it replaces.
      if let value = state["SubtitleStreamIndex"], subtitleOnceLoaded == nil, reload == nil {
        hearSubtitle((value as? NSNumber)?.intValue)
      }
      publishState()
      notifyState()
    }
    guard let error = ReceiverProtocol.loadErrorOf(message) else { return }
    // A late list the receiver refuses plays nothing. A load on its way makes no doubt of it: taken, it drops that rest.
    enqueues.filter { $0.value.lateLoad?.onMessage(message) != nil }.keys.sorted().forEach { dropRest($0) }
    if let load = pendingLoad, let outcome = load.tracker.onMessage(message) {
      settleLoad(load, outcome)
      return
    }
    if let pending = reload, let outcome = pending.tracker.onMessage(message) {
      settleReload(pending, outcome, recompute: true)
      return
    }
    // The receiver reports each failure once: an error that follows another is a failure of its own.
    delegate?.engine(self, didFailWithError: error.rawValue)
  }

  fileprivate func onVolume(_ volume: Double) {
    self.volume = volume
    publishState()
  }

  private func clearMedia(_ state: String) {
    cancelStopConfirm()
    hasMedia = false
    ours = nil
    title = nil
    imageUrl = nil
    playerState = state
    playSessionId = nil
    chosenAudio = nil
    chosenSubtitle = nil
    subtitleOnceLoaded = nil
    endSubtitleAsk()
    sessionPlayed = false
    reloadStarting = false
    stopTicking()
    setPause(true)
    setLoading(awaitingReceiver())
    publishState()
  }

  // iOS's SDK drops the media from the status the receiver stops on, then the status itself, where
  // Android's keeps both (cast-stop-from-tv-leaves-an-idle-status): our item stays, stopped, so Play
  // casts it again where it stopped. Kept, `ours` outlives `hasMedia` until a status brings media.
  private var keptStopped: Bool { !hasMedia && ours != nil }

  private func keepsStopped(_ status: CastMediaSnapshot?) -> Bool {
    guard ours?.itemId != nil else { return false }
    // A stop while our item buffers, no load on its way, drops the media with no reason, or the status (the bench,
    // 25/11).
    let buffering = playerState == State.buffering || playerState == State.loading
    let held = keptStopped || (hasMedia && buffering && !awaitingReceiver())
    guard let status else { return held }
    guard status.playerState == State.idle else { return false }
    return status.idleReason == Reason.cancelled || (held && status.idleReason == Reason.none)
  }

  /// `sure`: the receiver said it stopped. Otherwise the media went while our item buffered, which a stream the
  /// receiver starts again does too: the item shows loading, and the stop is said once nothing brings media back.
  private func holdStopped(sure: Bool) {
    if !keptStopped { log("stopped without media, item kept") }
    hasMedia = false
    playerState = State.idle
    timeSubtitleAsk()
    stopTicking()
    setPause(true)
    if sure {
      cancelStopConfirm()
      idleReason = Reason.cancelled
      setLoading(awaitingReceiver())
    } else if stopConfirm == nil {
      idleReason = Reason.interrupted
      setLoading(true)
      stopConfirm = deliver(CastEngineConstants.stopConfirmMs) { [weak self] in
        guard let self, self.stopConfirm != nil, self.keptStopped else { return }
        self.stopConfirm = nil
        self.idleReason = Reason.cancelled
        // That wait for media back was the stop's wait for another item: it is heard now, not once more later.
        self.stopWaitStarted = true
        self.setLoading(self.awaitingReceiver())
        self.publishState()
        self.notifyState()
      }
    }
    publishState()
    notifyState()
  }

  private func cancelStopConfirm() {
    stopConfirm?()
    stopConfirm = nil
  }

  private func reportState(_ state: String, reason: String, data: ReceiverCustomData?) {
    let wasError = playerState == State.idle && idleReason == Reason.error
    let wasFinished = playerState == State.idle && idleReason == Reason.finished
    let changed = playerState != state
    playerState = state
    idleReason = reason
    if changed { timeSubtitleAsk() }
    // The TV plays or loads something again: what it shows is no longer what a failed load left.
    if state != State.idle { failedLoadLeft = false }
    switch state {
    case State.playing:
      intendedPlayState = true
      setPause(false)
      setLoading(awaitingReceiver())
    case State.paused:
      intendedPlayState = false
      setPause(true)
      setLoading(awaitingReceiver())
    case State.buffering, State.loading:
      setLoading(true)
    case State.idle:
      setPause(true)
      if reason == Reason.error, !wasError { delegate?.engine(self, didFailWithError: Self.playbackError) }
      if reason == Reason.finished, !wasFinished { endWait(true) }
      // A stream change for the same item: a new play session follows. Any other idle is a stop.
      setLoading(reason == Reason.interrupted || awaitingReceiver())
    default:
      break
    }
    if data?.canSeek == true, let playSession = data?.playSessionId, playSession != readyToSeekFor {
      readyToSeekFor = playSession
      delegate?.engine(self, didBecomeReadyToSeek: true)
    }
  }

  private func awaitingReceiver() -> Bool { reload != nil || pendingLoad != nil || suspended }

  private func isBuffering() -> Bool { playerState == State.buffering || playerState == State.loading || awaitingReceiver() }

  /// Arms the wait for the next item, or cancels it. After the last item of the queue this engine cast
  /// the receiver fetches nothing: the end comes on the next turn, once this status is the engine's,
  /// not a spinner fifteen seconds later.
  private func endWait(_ armed: Bool) {
    cancelEndWait?()
    cancelEndWait = nil
    guard armed else { return }
    finishedPlaySession = playSessionId
    let lastOfOurQueue = castQueueEndsHere()
    log(lastOfOurQueue ? "idle finished, end of the queue" : "idle finished, waiting for the next item")
    cancelEndWait = deliver(lastOfOurQueue ? 0 : CastEngineConstants.nextItemWaitMs) { [weak self] in
      guard let self else { return }
      self.cancelEndWait = nil
      self.delegate?.engineDidReachEnd(self)
      self.notifyState()
    }
  }

  private func setPause(_ paused: Bool) {
    guard paused != reportedPause else { return }
    reportedPause = paused
    delegate?.engine(self, didChangePause: paused)
  }

  private func setLoading(_ loading: Bool) {
    guard loading != reportedLoading else { return }
    reportedLoading = loading
    delegate?.engine(self, didChangeLoading: loading)
  }

  // MARK: - Reloads

  private func startReload(
    target: Double, data: ReceiverCustomData, undo: @escaping () -> Void = {},
    completion: @escaping (CastLoadResult) -> Void = { _ in }, releaseCap: @escaping () -> Void = {},
    send: (@escaping (String) -> Void) -> Void
  ) {
    let previous = reload
    previous?.cancelTimer()
    // Replaced before the receiver answered: that request did not settle on its own.
    previous?.completion(.settled(.superseded))
    // A reload the receiver has not answered: when this one fails, what that one chose goes too.
    let undoAll: () -> Void = previous.map { previous in { undo(); previous.undo() } } ?? undo
    let tracker = ReceiverLoadTracker(request: ReceiverPlayRequest(items: [ReceiverItem(id: data.itemId)]), previousPlaySessionId: data.playSessionId)
    let cancelTimer = deliver(CastEngineConstants.loadTimeoutMs) { [weak self] in
      guard let self, let pending = self.reload, pending.tracker === tracker, let outcome = tracker.timeOut() else { return }
      self.settleReload(pending, outcome, recompute: true)
    }
    reload = Reload(
      tracker: tracker, cancelTimer: cancelTimer, undo: undoAll, itemId: data.itemId, completion: completion,
      releaseCap: releaseCap
    )
    failedLoadLeft = false
    endSubtitleAsk()
    // The TV's item is the one shown again.
    itemDuration = tvDuration
    sentAwaitsStatus = false
    position = target
    setLoading(true)
    publishState()
    notifyState()
    delegate?.engine(self, didUpdateProgress: position, duration: itemDuration, cacheSeconds: 0)
    send { [weak self] error in
      // Never sent: nothing will reload, so the position goes back to what the receiver reports.
      guard let self, let pending = self.reload, pending.tracker === tracker else { return }
      pending.cancelTimer()
      self.reload = nil
      pending.undo()
      self.publishState()
      self.notifyState()
      self.delegate?.engine(self, didFailWithError: error)
      self.recomputePosition()
      pending.completion(.notSent(error))
      self.afterStreamSettled()
    }
  }

  /// Inside a status, `publish` is false: the state goes out once that status is the engine's. Published before, it
  /// held the old stream's state with no reload on its way, a stop when the receiver ended that stream as cancelled,
  /// and the remote player closed on a quality change (bench, 09/12).
  private func settleReload(_ pending: Reload, _ outcome: ReceiverLoadOutcome, recompute: Bool, publish: Bool = true) {
    log("reload settled \(outcome.wireName)")
    pending.cancelTimer()
    reload = nil
    // Nothing reloaded on a failure or a timeout: the tracks go back to what the receiver plays.
    switch outcome {
    case .failed(let error, _):
      pending.undo()
      publishState()
      delegate?.engine(self, didFailWithError: error.rawValue)
    case .timedOut:
      pending.undo()
      publishState()
      delegate?.engine(self, didFailWithError: outcome.wireName)
    case .loaded, .superseded: break
    }
    if recompute { recomputePosition() }
    if publish { notifyState() }
    pending.completion(.settled(outcome))
    afterStreamSettled()
  }

  // Outside a status: back to the formula of the last one, with the media channel's own estimate.
  // Stopped, the SDK reports the stream at 0: the position stays where the item stopped.
  private func recomputePosition() {
    guard hasMedia, playerState != State.idle, let port = media, let status = port.status else {
      setLoading(isBuffering())
      return
    }
    position = currentPosition(of: status, port: port, data: ours)
    setLoading(isBuffering())
    publishState()
    delegate?.engine(self, didUpdateProgress: position, duration: itemDuration, cacheSeconds: 0)
  }

  // MARK: - Sending, never logged: every message carries the access token

  // What a command the channel could not send tells the host.
  private var reportFailure: (String) -> Void {
    { [weak self] error in
      guard let self else { return }
      self.delegate?.engine(self, didFailWithError: error)
    }
  }

  private func send(_ command: String, _ options: [String: Any], failed: @escaping (String) -> Void = { _ in }) {
    sendMessage(command, ReceiverProtocol.message(command: command, server: server, options: options), failed: failed)
  }

  private func sendMessage(
    _ command: String, _ message: [String: Any], sent: @escaping () -> Void = {}, failed: @escaping (String) -> Void = { _ in }
  ) {
    guard
      let data = try? JSONSerialization.data(withJSONObject: message, options: [.sortedKeys, .withoutEscapingSlashes]),
      let text = String(data: data, encoding: .utf8)
    else {
      log("\(command) could not be encoded")
      return
    }
    log("send \(command)")
    hub.send(namespace: ReceiverProtocol.namespace, text: text) { [weak self] error in
      guard let error else {
        sent()
        return
      }
      self?.log("\(command) not sent: \(error)")
      failed(error)
    }
  }

  // MARK: - Helpers

  // Our item, loaded and not stopped: the receiver's commands need one (spec §4).
  // A load on its way replaces it: a command would act on the old item.
  private func loadedItem() -> ReceiverCustomData? {
    guard hasMedia, playerState != State.idle, pendingLoad == nil, let data = ours, data.itemId != nil else { return nil }
    return data
  }

  // Our item, stopped with its media still in the status or kept through a stop that lost it, and
  // nothing on its way to replace it.
  private func stoppedItem() -> ReceiverCustomData? {
    guard hasMedia || keptStopped, playerState == State.idle, idleReason != Reason.interrupted, !awaitingReceiver(), !nextItemComing(),
      let data = ours, data.itemId != nil
    else { return nil }
    return data
  }

  // A finished item the receiver goes on from: the queue this engine cast has one after it, which the
  // receiver fetches while the end waits. Play then would race it with the finished item.
  private func nextItemComing() -> Bool { cancelEndWait != nil && playingIndex >= 0 && playingIndex < queue.count - 1 }

  // The receiver unfolds a lone typed episode into its series: that queue goes on past its one item.
  private func castQueueEndsHere() -> Bool {
    playingIndex >= 0 && playingIndex == queue.count - 1 && !(queue.count == 1 && queue[0].type == "Episode")
  }

  // The receiver names the item it plays, not which copy of one queued twice: the copy where the engine
  // is in the queue, else the one after it (the queue went on), else the one before (it went back),
  // else the first. After an end the queue went on: the one after it comes first.
  private func followQueue(_ itemId: String?, wentOn: Bool) {
    guard let itemId else { return }
    let order = wentOn ? [playingIndex + 1, playingIndex, playingIndex - 1] : [playingIndex, playingIndex + 1, playingIndex - 1]
    let near = order.first { queue.indices.contains($0) && queue[$0].id == itemId }
    playingIndex = near ?? queue.firstIndex { $0.id == itemId } ?? -1
  }

  private func notifyState() {
    holdStop()
    let state = HeardState(
      phase: phase, reconnecting: suspended, itemId: ours?.itemId, queue: queueItemIds, playingIndex: playingIndex,
      audio: ours == nil ? -1 : chosenAudio ?? ours?.audioStreamIndex ?? -1,
      subtitle: ours == nil ? -1 : chosenSubtitle ?? ours?.subtitleStreamIndex ?? -1,
      foreign: foreign, title: title, imageUrl: imageUrl, playMethod: ours?.playMethod, stopRequested: stopRequested
    )
    guard state != heardState else { return }
    heardState = state
    onStateChanged?()
  }

  // Before the state goes out: the first state that shows a stop starts its wait, one that shows none ends it.
  private func holdStop() {
    guard receiverStopped else {
      endStopHold()
      return
    }
    guard !stopWaitStarted else { return }
    stopWaitStarted = true
    stopHold = deliver(CastEngineConstants.stopHoldMs) { [weak self] in
      guard let self else { return }
      self.stopHold = nil
      self.notifyState()
    }
  }

  private func endStopHold() {
    stopHold?()
    stopHold = nil
    stopWaitStarted = false
  }

  private func publishState() {
    let data = ours
    let update = Published(
      position: position,
      duration: itemDuration,
      paused: playerState == State.paused || playerState == State.idle || playerState == State.unknown,
      itemId: data?.itemId,
      volume: volume,
      audio: data == nil ? -1 : chosenAudio ?? data?.audioStreamIndex ?? -1,
      subtitle: data == nil ? -1 : chosenSubtitle ?? data?.subtitleStreamIndex ?? -1
    )
    lock.lock()
    published = update
    lock.unlock()
  }

  private func read<T>(_ value: (Published) -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return value(published)
  }

  private func onMain() {
    #if DEBUG
      dispatchPrecondition(condition: .onQueue(.main))
    #endif
  }

  private static func duration(of data: ReceiverCustomData?, streamDuration: TimeInterval) -> Double {
    if let ticks = data?.runtimeTicks, ticks > 0 { return Double(ticks) / ReceiverProtocol.ticksPerSecond }
    if streamDuration.isFinite, streamDuration > 0 { return streamDuration }
    return 0
  }

  // The reporting messages carry data.PlayState, as an object or as the JSON text of one.
  private static func playState(of message: ReceiverMessage) -> [String: Any]? {
    guard case .parsed(let json) = message else { return nil }
    let data: [String: Any]?
    if let object = json["data"] as? [String: Any] {
      data = object
    } else if let text = json["data"] as? String {
      data = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
    } else {
      data = nil
    }
    return data?["PlayState"] as? [String: Any]
  }

  // CastMapping's names for the player state and the idle reason.
  private enum State {
    static let playing = "playing"
    static let paused = "paused"
    static let buffering = "buffering"
    static let loading = "loading"
    static let idle = "idle"
    static let unknown = "unknown"
  }

  private enum Reason {
    static let none = "none"
    static let error = "error"
    static let interrupted = "interrupted"
    static let finished = "finished"
    static let cancelled = "cancelled"
  }
}

// A listener per media client: a status the replaced client still had queued must not count.
private final class MediaEar: CastMediaListener {
  private weak var engine: CastEngine?
  private weak var port: CastMediaPort?

  init(engine: CastEngine, port: CastMediaPort) {
    self.engine = engine
    self.port = port
  }

  func castMediaDidUpdateStatus() {
    guard let port else { return }
    engine?.onStatus(from: port)
  }
}

private final class BusEar: ReceiverBusListener {
  private weak var engine: CastEngine?

  init(engine: CastEngine) { self.engine = engine }

  func receiverBusDidReceive(_ raw: String) { engine?.onBusMessage(ReceiverProtocol.parseMessage(raw)) }
  func receiverBusDidBecomeReady(sessionId: String) { engine?.onBusReady(sessionId: sessionId) }

  // The session listener ends the binding, with the SDK's reason: the hub's end carries none.
  func receiverBusDidLose(sessionId: String?, ended: Bool) {
    if !ended { engine?.suspendBinding(sessionId: sessionId) }
  }
}

private final class SessionEar: CastSessionListener {
  private weak var engine: CastEngine?

  init(engine: CastEngine) { self.engine = engine }

  func castSessionDidSuspend(sessionId: String?) { engine?.suspendBinding(sessionId: sessionId) }
  func castSessionDidResume(_ session: CastSessionPort) { engine?.resumeBinding(session) }
  func castSessionDidEnd(sessionId: String?, error: String?) { engine?.endBinding(sessionId: sessionId, error: error) }
  func castSessionDidReceiveVolume(_ volume: Double, muted: Bool) { engine?.onVolume(volume) }
}
