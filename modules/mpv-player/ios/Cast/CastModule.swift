import ExpoModulesCore

#if os(iOS) && !targetEnvironment(macCatalyst)
import GoogleCast

/// The Cast SDK, owned by the module: context, discovery, session, custom channels and the
/// media status, published to JS as the events and records of Cast.types.ts. SDK calls run
/// on the main thread; the synchronous getters answer from caches the listeners keep current.
public class CastModule: Module {
  private var listener: CastListener?
  // The hub holds the SDK channel of each namespace and its listeners weakly: the module keeps the
  // relay of what JS asked to hear, so that a session end lets go of exactly that.
  private let hub = ReceiverChannelHub.shared
  private var jsChannels: [String: (relay: ReceiverRelay, subscription: ReceiverSubscription)] = [:]
  // The caches are written on the main thread and read by the synchronous getters from
  // the JS thread; Swift collections are not safe to read while they are replaced.
  private let cacheLock = NSLock()
  private var cachedState: String?
  private var cachedSession: [String: Any?]?
  private var observedClient: GCKRemoteMediaClient?
  // What the output sheet reads of the receiver through a suspension, which drops the media client.
  private var heardStatus = LastHeardStatus<GCKMediaStatus>()
  // The target hub outlives the module, like the channel hub: it holds the port, the devices and the
  // target state, and holds the module's relay weakly.
  private let remoteTargets = RemoteTargetHub.shared
  private var targetRelay: TargetRelay?
  private var removePlaybackRelay: (() -> Void)?
  private var removeFailureRelay: (() -> Void)?
  // Set in OnCreate: a module gone with a JS reload stops hearing the remote player requests.
  private var stopHearingRequests: (() -> Void)?
  // Held until the receiver answers or the wait ends: a request keeps its delegate weakly.
  private var statusRequests: [StatusRequest] = []

  /// A status holds the position of its report: the record also says where the receiver is now, as the SDK
  /// estimates it from that report and the time since.
  private static func mediaStatusRecord(_ client: GCKRemoteMediaClient?) -> [String: Any?]? {
    guard var record = CastRecords.mediaStatus(client?.mediaStatus), let client else { return nil }
    record["approximateStreamPosition"] = client.approximateStreamPosition()
    return record
  }

  /// What the next launch uses, and the build's default followed while nothing is chosen (Cast.types.ts).
  private static func receiverChannelState(_ stored: String?) -> [String: String] {
    let infoPlist = Bundle.main.infoDictionary ?? [:]
    return [
      "channel": CastMapping.receiverChannel(stored: stored, infoPlist: infoPlist).rawValue,
      "defaultChannel": CastMapping.receiverChannel(stored: nil, infoPlist: infoPlist).rawValue,
    ]
  }

  private func cached<T>(_ read: () -> T) -> T {
    cacheLock.lock()
    defer { cacheLock.unlock() }
    return read()
  }

  // JS holds the Play On list itself: its device records are the Cast receivers'.
  private static func castRecords(_ devices: [TargetDevice]) -> [[String: Any?]] {
    devices.filter { $0.kind == RemoteTarget.kindCast }.map { $0.toDictionary() }
  }

  public func definition() -> ModuleDefinition {
    Name("StreamyfinCast")

    Events(
      "onCastStateChanged", "onDevicesChanged", "onSessionEvent", "onMediaStatusChanged", "onReceiverMessage",
      "onRemoteTargetChanged", "onRemotePlaybackChanged", "onRemotePlaybackFailed", "onOutputPickerAction",
      "onOutputPickerDismissed", "onRemotePlayerRequested", "onReceiverStopping", "onPlayOnAction"
    )

    OnCreate { [weak self] in
      // The output sheet outlives a JS reload like the hub; it reaches JS through the module in place.
      let presenter = OutputPickerPresenter.shared
      // What a Play On device plays is what JS published of it; a receiver's is its media status.
      let playOn: () -> RemotePlaybackSnapshot? = {
        RemoteTargetHub.shared.snapshot.target?.kind == RemoteTarget.kindPlayOn ? RemotePlayback.shared.snapshot : nil
      }
      presenter.receiverCanMute = { RemotePlayback.shared.snapshot.capabilities?.mute ?? true }
      presenter.receiverTitle = {
        if let device = playOn() { return device.isPlayingSomething ? device.title : nil }
        guard let status = self?.heardMediaStatus() else { return nil }
        return CastMapping.playingTitle(
          status.playerState.rawValue, title: status.mediaInformation?.metadata?.string(forKey: kGCKMetadataKeyTitle)
        )
      }
      presenter.receiverPlaying = {
        if let device = playOn() { return device.isPlayingSomething }
        return CastMapping.isPlaying(self?.heardMediaStatus()?.playerState.rawValue ?? 0)
      }
      presenter.receiverGoesOnHere = {
        if let device = playOn() { return device.goesOnHere }
        guard let media = self?.heardMediaStatus()?.mediaInformation else { return false }
        let data = ReceiverProtocol.parseCustomData(media.customData as? [String: Any])
        return CastMapping.goesOnHere(
          metadataType: media.metadata?.metadataType.rawValue, contentType: media.contentType, itemId: data.itemId,
          liveStreamId: data.liveStreamId
        )
      }
      presenter.onDismissed = { self?.sendEvent("onOutputPickerDismissed", [:]) }
      presenter.openRemote = { self?.sendEvent("onOutputPickerAction", ["action": "remote"]) }
      // The local player's Remote; JS takes the request through consume.
      self?.stopHearingRequests = RemotePlayerRequests.shared.listen {
        self?.sendEvent("onRemotePlayerRequested", [:])
      }
    }

    OnDestroy {
      self.stopHearingRequests?()
      self.stopHearingRequests = nil
      // The holder outlives a JS reload, like the hub: this instance stops hearing it.
      let removePlaybackRelay = self.removePlaybackRelay
      let removeFailureRelay = self.removeFailureRelay
      DispatchQueue.main.async {
        OutputPickerPresenter.shared.dismiss()
        removePlaybackRelay?()
        removeFailureRelay?()
      }
    }

    OnStartObserving {
      DispatchQueue.main.async { self.ensureListening() }
    }

    // Only once JS listens: an action sent before that is lost.
    OnStartObserving("onPlayOnAction") {
      DispatchQueue.main.async {
        self.ensureListening()
        PlayOnTargetPort.shared.onAction = { [weak self] deviceId, action in
          self?.sendEvent("onPlayOnAction", ["deviceId": deviceId, "action": action.body])
        }
      }
    }

    // False when the build names no receiver for the channel in force: the context was never created.
    Function("isAvailable") { GCKCastContext.isSharedInstanceInitialized() }

    Function("getReceiverChannel") { () -> [String: String] in
      Self.receiverChannelState(UserDefaults.standard.string(forKey: CastMapping.storedChannelKey))
    }

    // The SDK is left alone: its context is set up once per launch, so the choice applies at the next one.
    AsyncFunction("setReceiverChannel") { (channel: String?) -> [String: String] in
      let infoPlist = Bundle.main.infoDictionary ?? [:]
      let stored = CastMapping.storeReceiverChannel(channel, in: UserDefaults.standard, infoPlist: infoPlist)
      return Self.receiverChannelState(stored.rawValue)
    }

    Function("getCastState") { () -> String? in
      if self.listener == nil { DispatchQueue.main.async { self.ensureListening() } }
      return self.cached { self.cachedState }
    }

    // Play Services are an Android thing; the screens treat "nothing to report" as fine.
    Function("getPlayServicesState") { () -> String? in nil }

    AsyncFunction("showPlayServicesErrorDialog") { (_: String) in }

    Function("getDevices") { Self.castRecords(self.remoteTargets.devices) }

    // The Jellyfin devices JS found, listed by the output sheet beside the Cast receivers.
    AsyncFunction("setPlayOnDevices") { (devices: [PlayOnDeviceRecord]) in
      self.ensureListening()
      PlayOnTargetPort.shared.setDevices(devices.map(\.device))
    }.runOnQueue(.main)

    AsyncFunction("publishPlayOnPlayback") { (record: PlayOnPlaybackStateRecord) in
      self.ensureListening()
      guard self.remoteTargets.snapshot.target?.id == record.deviceId else { return }
      let playback = record.playback
      // The engine first: the sheet reads what the device can do as the level redraws it.
      (RemotePlayback.shared.engine as? PlayOnEngine)?.publish(playback)
      if let level = playback.volume {
        PlayOnTargetPort.shared.reportVolume(deviceId: record.deviceId, level: level, muted: playback.muted)
      }
    }.runOnQueue(.main)

    AsyncFunction("answerPlayOnLoad") { (requestId: String, result: PlayOnLoadResultRecord) in
      (RemotePlayback.shared.engine as? PlayOnEngine)?.answer(requestId: requestId, result: result.result)
    }.runOnQueue(.main)

    AsyncFunction("endPlayOnSession") { (deviceId: String, error: String?) in
      PlayOnTargetPort.shared.end(deviceId: deviceId, error: error)
    }.runOnQueue(.main)

    AsyncFunction("startDiscovery") {
      self.ensureListening()
      self.remoteTargets.startDiscovery(owner: RemoteTargetHub.appDiscovery)
    }.runOnQueue(.main)

    AsyncFunction("stopDiscovery") {
      self.remoteTargets.stopDiscovery(owner: RemoteTargetHub.appDiscovery)
    }.runOnQueue(.main)

    Function("getRemoteTarget") { () -> [String: Any?] in
      if self.listener == nil { DispatchQueue.main.async { self.ensureListening() } }
      return self.remoteTargets.snapshot.toDictionary()
    }

    // What the TV plays, as the holder of the remote engine publishes it.
    Function("getRemotePlayback") { () -> [String: Any?] in
      if self.listener == nil { DispatchQueue.main.async { self.ensureListening() } }
      return RemotePlayback.shared.snapshot.toDictionary()
    }

    // The account's server for the remote engine: none drops the engine, sending nothing to the TV.
    AsyncFunction("setRemoteServer") { (record: ReceiverServerRecord?) in
      self.ensureListening()
      RemotePlayback.shared.setServer(record?.server)
    }.runOnQueue(.main)

    // A load through the session's engine, answered once it settles: RemoteLoadResult in Cast.types.ts. The session
    // JS checked can have changed before this main-queue run: the engine then sends nothing.
    AsyncFunction("loadOnReceiver") {
      (server: ReceiverServerRecord, request: ReceiverPlayRequestRecord, sessionId: String?, promise: Promise) in
      self.ensureListening()
      RemotePlayback.shared.load(server: server.server, request: request.request, sessionId: sessionId) { result in
        promise.resolve(RemotePlayback.resultForJs(result))
      }
    }.runOnQueue(.main)

    // The TV's item again where it is, under the server given: how a quality change applies its cap, and a subtitle
    // the server just downloaded plays (nil keeps the TV's), with the audio as the server numbers it now (nil keeps the
    // index the TV plays). Answered once it settles, as a load.
    AsyncFunction("reloadOnReceiver") {
      (server: ReceiverServerRecord, subtitleStreamIndex: Int?, audioStreamIndex: Int?, promise: Promise) in
      self.ensureListening()
      RemotePlayback.shared.reload(
        server: server.server, subtitleStreamIndex: subtitleStreamIndex, audioStreamIndex: audioStreamIndex
      ) { result in
        promise.resolve(RemotePlayback.resultForJs(result))
      }
    }.runOnQueue(.main)

    // The remote player's menus: a track by Jellyfin index, -1 for no subtitles.
    AsyncFunction("setRemoteAudioTrack") { (index: Int) in
      self.ensureListening()
      RemotePlayback.shared.setAudioTrack(index)
    }.runOnQueue(.main)

    AsyncFunction("setRemoteSubtitleTrack") { (index: Int) in
      self.ensureListening()
      RemotePlayback.shared.setSubtitleTrack(index)
    }.runOnQueue(.main)

    // Next or previous inside the receiver's queue: a list that is not a series moves there.
    AsyncFunction("skipOnReceiver") { (direction: String) in
      self.ensureListening()
      guard let engine = RemotePlayback.shared.engine else { return }
      switch direction {
      case "next": engine.skipToNext()
      case "previous": engine.skipToPrevious()
      default: break
      }
    }.runOnQueue(.main)

    // False when discovery does not know the device; the state then follows the session events.
    AsyncFunction("connectToDevice") { (deviceId: String) -> Bool in
      self.ensureListening()
      return self.remoteTargets.connect(deviceId: deviceId)
    }.runOnQueue(.main)

    AsyncFunction("disconnect") { (stopPlayback: Bool) in
      self.ensureListening()
      self.remoteTargets.disconnect(stopPlayback: stopPlayback)
    }.runOnQueue(.main)

    // JS read the receiver's stop on the server: a Stop waiting for it closes the receiver app.
    AsyncFunction("reportReceiverStopped") { (deviceId: String) in
      self.remoteTargets.receiverStopReported(deviceId: deviceId)
    }.runOnQueue(.main)

    // Only for a connected receiver; the state follows what the SDK reports back.
    AsyncFunction("setTargetVolume") { (level: Double) in
      self.ensureListening()
      self.remoteTargets.setVolume(level)
    }.runOnQueue(.main)

    AsyncFunction("setTargetMuted") { (muted: Bool) in
      self.ensureListening()
      self.remoteTargets.setMuted(muted)
    }.runOnQueue(.main)

    Function("getCurrentSession") { () -> [String: Any?]? in
      if self.listener == nil { DispatchQueue.main.async { self.ensureListening() } }
      return self.cached { self.cachedSession }
    }

    // A request kept while JS did not listen (a JS reload), given once: its age in ms.
    Function("consumePendingRemotePlayerRequest") { () -> Double? in RemotePlayerRequests.shared.consume() }

    // The output sheet (Cast receivers, AirPlay, this device): true once on screen, false where it cannot show.
    AsyncFunction("presentOutputPicker") { (options: [String: Any]) -> Bool in
      self.ensureListening()
      let presenter = OutputPickerPresenter.shared
      let strings = (options["strings"] as? [String: Any] ?? [:]).compactMapValues { $0 as? String }
      presenter.strings = OutputPickerStrings(strings)
      // The button's own view, which the popover follows across a rotation; its frame is the fallback.
      let anchorView = (options["anchorTag"] as? NSNumber).flatMap {
        self.appContext?.findView(withTag: $0.intValue, ofType: UIView.self)
      }
      // JS leaves this device out (a SyncPlay member): it only stops the receiver then.
      let onPlayHere: (() -> Void)? =
        (options["playHere"] as? Bool) == false ? nil : { self.sendEvent("onOutputPickerAction", ["action": "playHere"]) }
      // Held by the presenter only while the sheet is up.
      return presenter.present(
        anchor: Self.anchorRect(options["anchor"]), anchorView: anchorView,
        playingHere: options["playingHere"] as? String,
        onPlayHere: onPlayHere,
        onRemote: presenter.openRemote
      )
    }.runOnQueue(.main)

    // Its caller opens a player over the sheet (the music player after a queue moved from it): gone without
    // animation, the sheet leaves no dismissal running under the player's presentation.
    AsyncFunction("dismissOutputPicker") {
      OutputPickerPresenter.shared.dismissForPlayer()
    }.runOnQueue(.main)

    // The hub adds the namespace's channel to every session it is given, a resume included, so
    // the relay hears the receiver from the next session on as well.
    AsyncFunction("addChannel") { (namespace: String) -> [String: Any] in
      self.ensureListening()
      if self.jsChannels[namespace] == nil {
        let relay = ReceiverRelay { [weak self] raw in self?.emitReceiverMessage(namespace, raw) }
        self.jsChannels[namespace] = (relay, self.hub.subscribe(namespace: namespace, listener: relay))
      }
      return ["namespace": namespace, "connected": self.hub.isReady(namespace: namespace)]
    }.runOnQueue(.main)

    AsyncFunction("removeChannel") { (namespace: String) in
      // Only JS stops hearing: the engine may still listen on the same channel.
      self.jsChannels.removeValue(forKey: namespace)?.subscription.remove()
    }.runOnQueue(.main)

    // The session JS meant the message for: the current one may have changed between the JS check
    // and this main-queue run, and the hub then sends nothing.
    AsyncFunction("sendMessage") { (namespace: String, message: String, sessionId: String?, promise: Promise) in
      self.ensureListening()
      self.hub.send(namespace: namespace, text: message, sessionId: sessionId) { error in
        guard let error else {
          promise.resolve(nil)
          return
        }
        switch error {
        case ReceiverChannelHub.noSessionError:
          promise.reject("ERR_CAST_NO_SESSION", error)
        case ReceiverChannelHub.otherSessionError:
          promise.reject(ReceiverChannelHub.otherSessionCode, error)
        default:
          promise.reject("ERR_CAST_SEND", error)
        }
      }
    }.runOnQueue(.main)

    // Each transport call names the session JS meant it for: the current one may have
    // changed between the JS check and this main-queue run.
    AsyncFunction("getMediaStatus") { (sessionId: String?) -> [String: Any?]? in
      Self.mediaStatusRecord(self.ownSession(sessionId)?.remoteMediaClient)
    }.runOnQueue(.main)

    // The status held is the receiver's last report, which comes on events only: this asks the receiver, whose
    // answer says where it is. The record comes with the answer, or as it stands once timeoutMs pass. A resume
    // hands the session a new client: the record is read from the one it holds then, and is fresh only when the
    // receiver answered that one.
    AsyncFunction("requestMediaStatus") { (sessionId: String, timeoutMs: Double, promise: Promise) in
      guard let client = self.ownSession(sessionId)?.remoteMediaClient else {
        promise.resolve(CastMapping.requestedStatus(nil, answered: false))
        return
      }
      let answer = StatusRequest { [weak self] request, answered in
        self?.statusRequests.removeAll { $0 === request }
        let now = self?.ownSession(sessionId)?.remoteMediaClient
        promise.resolve(CastMapping.requestedStatus(Self.mediaStatusRecord(now), answered: answered && now === client))
      }
      self.statusRequests.append(answer)
      client.requestStatus().delegate = answer
      DispatchQueue.main.asyncAfter(deadline: .now() + timeoutMs / 1000) { answer.finish(answered: false) }
    }.runOnQueue(.main)

    AsyncFunction("play") { (sessionId: String?) in self.ownSession(sessionId)?.remoteMediaClient?.play() }.runOnQueue(.main)
    AsyncFunction("pause") { (sessionId: String?) in self.ownSession(sessionId)?.remoteMediaClient?.pause() }.runOnQueue(.main)
    AsyncFunction("stop") { (sessionId: String?) in self.ownSession(sessionId)?.remoteMediaClient?.stop() }.runOnQueue(.main)
    AsyncFunction("seek") { (positionSeconds: Double, sessionId: String?) in
      let options = GCKMediaSeekOptions()
      options.interval = positionSeconds
      self.ownSession(sessionId)?.remoteMediaClient?.seek(with: options)
    }.runOnQueue(.main)
  }

  // Main thread only: the SDK expects it, and the caches are written here alone.
  private func ensureListening() {
    CastContextBootstrap.initializeIfNeeded()
    // Reached from OnStartObserving without isAvailable(): a build without a receiver has no context.
    let castReady = GCKCastContext.isSharedInstanceInitialized()
    var newListener: CastListener?
    if castReady && listener == nil {
      // Before the module's own listener and before a present session is announced: whatever JS
      // sends on hearing of a session finds the hub attached to it.
      GoogleCastChannelBinding.install()
      newListener = CastListener(module: self)
      listener = newListener
    }
    listenToTargets()
    guard let listener = newListener else { return }
    let context = GCKCastContext.sharedInstance()
    context.sessionManager.add(listener)
    NotificationCenter.default.addObserver(
      listener, selector: #selector(CastListener.castStateDidChange), name: .gckCastStateDidChange, object: nil
    )
    updateState(Int(context.castState.rawValue))
    if let session = context.sessionManager.currentCastSession {
      observe(session)
      updateSession(session)
      // A session resumed by the SDK before JS listened (a relaunch) is announced like a
      // resume, or the hooks would never see it.
      emitSession("resumed", session, error: nil)
    }
  }

  // The hub and the holder, which Play On needs with or without Cast.
  private func listenToTargets() {
    guard targetRelay == nil else { return }
    // Relayed before the port is installed: a session the port finds running reaches JS as connected.
    let relay = TargetRelay(module: self)
    targetRelay = relay
    _ = remoteTargets.addListener(relay)
    removePlaybackRelay = RemotePlayback.shared.addListener { [weak self] snapshot in
      self?.sendEvent("onRemotePlaybackChanged", snapshot.toDictionary())
      // The sheet reads a Play On device's title and state from the holder.
      OutputPickerPresenter.shared.refresh()
    }
    // A failure of the TV with no remote screen up, with the state it came in: JS says it.
    removeFailureRelay = RemotePlayback.shared.addErrorListener { [weak self] error in
      self?.sendEvent("onRemotePlaybackFailed", ["error": error, "state": RemotePlayback.shared.snapshot.toDictionary()])
    }
    RemoteTargets.installDefault()
  }

  private func currentSession() -> GCKCastSession? {
    ensureListening()
    guard GCKCastContext.isSharedInstanceInitialized() else { return nil }
    return GCKCastContext.sharedInstance().sessionManager.currentCastSession
  }

  private func ownSession(_ sessionId: String?) -> GCKCastSession? {
    guard let session = currentSession() else { return nil }
    if let sessionId, session.sessionID != sessionId { return nil }
    return session
  }

  fileprivate func updateState(_ rawValue: Int) {
    guard let name = CastMapping.castStateName(rawValue), name != cached({ cachedState }) else { return }
    cached { cachedState = name }
    sendEvent("onCastStateChanged", ["state": name])
  }

  fileprivate func emitDevices(_ devices: [TargetDevice]) {
    sendEvent("onDevicesChanged", ["devices": Self.castRecords(devices)])
  }

  fileprivate func emitReceiverStopping(_ device: TargetDevice) {
    sendEvent("onReceiverStopping", ["deviceId": device.id])
  }

  fileprivate func emitRemoteTarget(_ snapshot: RemoteTargetSnapshot) {
    sendEvent("onRemoteTargetChanged", snapshot.toDictionary())
  }

  fileprivate func updateSession(_ session: GCKCastSession?) {
    let record = CastRecords.session(session)
    cached { cachedSession = record }
  }

  fileprivate func emitSession(_ event: String, _ session: GCKSession, error: Error?) {
    var payload: [String: Any?] = [
      "event": event,
      "sessionId": session.sessionID,
      "error": CastMapping.sessionEndError(error),
    ]
    // A disconnect without stop ends without an error too, and may leave the TV playing: the stop reporter
    // checks the receiver for it instead of taking the end for a closed receiver.
    if event == "ended" && remoteTargets.disconnectedWithoutStop { payload["withoutStop"] = true }
    sendEvent("onSessionEvent", payload)
  }

  fileprivate func observe(_ session: GCKCastSession) {
    guard let client = session.remoteMediaClient, client !== observedClient, let listener else { return }
    observedClient?.remove(listener)
    client.add(listener)
    observedClient = client
  }

  fileprivate func stopObserving() {
    if let listener { observedClient?.remove(listener) }
    observedClient = nil
  }

  fileprivate func suspended() {
    // Before the client goes: the sheet keeps what the receiver plays until it reports again.
    heardStatus.hold(observedClient?.mediaStatus)
    stopObserving()
  }

  fileprivate func forgetHeardStatus() {
    heardStatus.forget()
  }

  private func heardMediaStatus() -> GCKMediaStatus? {
    heardStatus.read(observedClient?.mediaStatus)
  }

  fileprivate func sessionEnded() {
    heardStatus.forget()
    stopObserving()
    // The JS side opens its channels again on the next session's first command.
    jsChannels.values.forEach { $0.subscription.remove() }
    jsChannels.removeAll()
    updateSession(nil)
  }

  fileprivate func emitMediaStatus(_ status: GCKMediaStatus?) {
    heardStatus.forget()
    // No status is no news: one cleared as a session goes down does not say the receiver plays nothing.
    if let status { remoteTargets.mediaChanged(playing: CastMapping.isPlaying(status.playerState.rawValue)) }
    sendEvent("onMediaStatusChanged", ["status": CastRecords.mediaStatus(status)])
    OutputPickerPresenter.shared.refresh()
  }

  /// The button's frame in window points, as JS measures it.
  private static func anchorRect(_ anchor: Any?) -> CGRect? {
    guard let frame = anchor as? [String: Any],
      let x = (frame["x"] as? NSNumber)?.doubleValue, let y = (frame["y"] as? NSNumber)?.doubleValue,
      let width = (frame["width"] as? NSNumber)?.doubleValue, let height = (frame["height"] as? NSNumber)?.doubleValue
    else { return nil }
    return CGRect(x: x, y: y, width: width, height: height)
  }

  fileprivate func emitReceiverMessage(_ namespace: String, _ message: String) {
    sendEvent("onReceiverMessage", ["namespace": namespace, "message": message])
  }
}

/// What JS hears of the target and the devices, held by the module: the target hub holds its listeners weakly.
private final class TargetRelay: RemoteTargetListener {
  private weak var module: CastModule?

  init(module: CastModule) {
    self.module = module
  }

  func remoteTargetDidChange(_ snapshot: RemoteTargetSnapshot) {
    module?.emitRemoteTarget(snapshot)
  }

  func remoteTargetDevicesDidChange(_ devices: [TargetDevice]) {
    module?.emitDevices(devices)
  }

  func receiverStopping(_ device: TargetDevice) {
    module?.emitReceiverStopping(device)
  }
}

/// What JS hears of the receiver, held by the module: the hub holds its listeners weakly.
private final class ReceiverRelay: ReceiverBusListener {
  private let onMessage: (String) -> Void

  init(onMessage: @escaping (String) -> Void) {
    self.onMessage = onMessage
  }

  func receiverBusDidReceive(_ raw: String) {
    onMessage(raw)
  }

  func receiverBusDidBecomeReady(sessionId: String) {}

  func receiverBusDidLose(sessionId: String?, ended: Bool) {}
}

/// The SDK delegates, in one object the module owns; every callback lands on the main thread. The
/// device list comes through the target hub's port.
private class CastListener: NSObject, GCKSessionManagerListener, GCKRemoteMediaClientListener {
  private weak var module: CastModule?

  init(module: CastModule) {
    self.module = module
  }

  @objc func castStateDidChange() {
    guard GCKCastContext.isSharedInstanceInitialized() else { return }
    module?.updateState(Int(GCKCastContext.sharedInstance().castState.rawValue))
  }

  func sessionManager(_ sessionManager: GCKSessionManager, willStart session: GCKSession) {
    module?.forgetHeardStatus()
    module?.emitSession("starting", session, error: nil)
  }

  func sessionManager(_ sessionManager: GCKSessionManager, didStart session: GCKSession) {
    if let cast = session as? GCKCastSession {
      module?.observe(cast)
      module?.updateSession(cast)
    }
    module?.emitSession("started", session, error: nil)
  }

  func sessionManager(_ sessionManager: GCKSessionManager, didFailToStart session: GCKSession, withError error: Error) {
    module?.emitSession("startFailed", session, error: error)
  }

  func sessionManager(_ sessionManager: GCKSessionManager, didSuspend session: GCKSession, with reason: GCKConnectionSuspendReason) {
    module?.suspended()
    module?.emitSession("suspended", session, error: nil)
  }

  func sessionManager(_ sessionManager: GCKSessionManager, willResumeSession session: GCKSession) {
    module?.emitSession("resuming", session, error: nil)
  }

  func sessionManager(_ sessionManager: GCKSessionManager, didResumeSession session: GCKSession) {
    if let cast = session as? GCKCastSession {
      module?.observe(cast)
      module?.updateSession(cast)
    }
    module?.emitSession("resumed", session, error: nil)
  }

  func sessionManager(_ sessionManager: GCKSessionManager, willEnd session: GCKSession) {
    module?.emitSession("ending", session, error: nil)
  }

  func sessionManager(_ sessionManager: GCKSessionManager, didEnd session: GCKSession, withError error: Error?) {
    module?.sessionEnded()
    module?.emitSession("ended", session, error: error)
  }

  func remoteMediaClient(_ client: GCKRemoteMediaClient, didUpdate mediaStatus: GCKMediaStatus?) {
    module?.emitMediaStatus(mediaStatus)
  }
}

/// A status asked of the receiver: done once, at its answer, its failure, or the end of the wait.
private final class StatusRequest: NSObject, GCKRequestDelegate {
  private var done: ((StatusRequest, Bool) -> Void)?

  /// `done` runs once, told whether the receiver answered.
  init(done: @escaping (StatusRequest, Bool) -> Void) {
    self.done = done
  }

  func finish(answered: Bool) {
    let run = done
    done = nil
    run?(self, answered)
  }

  func requestDidComplete(_ request: GCKRequest) { finish(answered: true) }
  func request(_ request: GCKRequest, didFailWithError error: GCKError) { finish(answered: false) }
  func request(_ request: GCKRequest, didAbortWith abortReason: GCKRequestAbortReason) { finish(answered: false) }
}
#else
/// tvOS and Catalyst carry no Cast: the module answers unavailable and the JS side does nothing.
public class CastModule: Module {
  public func definition() -> ModuleDefinition {
    Name("StreamyfinCast")

    Events(
      "onCastStateChanged", "onDevicesChanged", "onSessionEvent", "onMediaStatusChanged", "onReceiverMessage",
      "onRemoteTargetChanged", "onRemotePlaybackChanged", "onRemotePlaybackFailed", "onOutputPickerAction",
      "onOutputPickerDismissed", "onRemotePlayerRequested", "onReceiverStopping", "onPlayOnAction"
    )

    Function("isAvailable") { false }
    Function("getReceiverChannel") { () -> [String: String]? in nil }
    AsyncFunction("setReceiverChannel") { (_: String?) -> [String: String]? in nil }
    Function("getCastState") { () -> String? in nil }
    Function("getPlayServicesState") { () -> String? in nil }
    Function("getDevices") { [[String: Any]]() }
    Function("getCurrentSession") { () -> [String: Any]? in nil }
    Function("getRemoteTarget") { () -> [String: Any?] in RemoteTargetSnapshot.none.toDictionary() }
    Function("getRemotePlayback") { () -> [String: Any?] in RemotePlaybackSnapshot.none.toDictionary() }
    Function("consumePendingRemotePlayerRequest") { () -> Double? in nil }
    AsyncFunction("setRemoteServer") { (_: [String: Any]?) in }
    // No Cast here: a load is never sent.
    AsyncFunction("loadOnReceiver") { (_: [String: Any], _: [String: Any], _: String?) -> [String: Any] in
      ["outcome": "notSent", "error": "No Cast on this platform"]
    }
    AsyncFunction("reloadOnReceiver") { (_: [String: Any], _: Int?, _: Int?) -> [String: Any] in
      ["outcome": "notSent", "error": "No Cast on this platform"]
    }
    AsyncFunction("skipOnReceiver") { (_: String) in }
    AsyncFunction("setRemoteAudioTrack") { (_: Int) in }
    AsyncFunction("setRemoteSubtitleTrack") { (_: Int) in }
    AsyncFunction("connectToDevice") { (_: String) -> Bool in false }
    AsyncFunction("disconnect") { (_: Bool) in }
    AsyncFunction("reportReceiverStopped") { (_: String) in }
    AsyncFunction("setTargetVolume") { (_: Double) in }
    AsyncFunction("setTargetMuted") { (_: Bool) in }
    // No sheet on a TV or a Mac: the JS side keeps its button hidden there.
    AsyncFunction("presentOutputPicker") { (_: [String: Any]) -> Bool in false }
    AsyncFunction("dismissOutputPicker") {}
    // No remote control on a TV or a Mac either.
    AsyncFunction("setPlayOnDevices") { (_: [[String: Any]]) in }
    AsyncFunction("publishPlayOnPlayback") { (_: [String: Any]) in }
    AsyncFunction("answerPlayOnLoad") { (_: String, _: [String: Any]) in }
    AsyncFunction("endPlayOnSession") { (_: String, _: String?) in }
  }
}
#endif
