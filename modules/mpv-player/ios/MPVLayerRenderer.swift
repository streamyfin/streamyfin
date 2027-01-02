import UIKit
import MPVKit
import CoreMedia
import CoreVideo
import AVFoundation

protocol MPVLayerRendererDelegate: AnyObject {
    /// `loadGeneration` names the load whose file produced the position.
    func renderer(_ renderer: MPVLayerRenderer, didUpdatePosition position: Double, duration: Double, cacheSeconds: Double, loadGeneration: UInt)
    func renderer(_ renderer: MPVLayerRenderer, didChangePause isPaused: Bool)
    func renderer(_ renderer: MPVLayerRenderer, didChangeLoading isLoading: Bool, loadGeneration: UInt)
    func renderer(_ renderer: MPVLayerRenderer, didBecomeReadyToSeek: Bool, loadGeneration: UInt)
    func renderer(_ renderer: MPVLayerRenderer, didBecomeTracksReady: Bool, loadGeneration: UInt)
    func renderer(_ renderer: MPVLayerRenderer, didDetectHDRMode mode: HDRMode, fps: Double)
    func renderer(_ renderer: MPVLayerRenderer, didSelectAudioOutput audioOutput: String)
    func rendererPlaybackDidRestart(_ renderer: MPVLayerRenderer, loadGeneration: UInt)
    /// Fired only for a genuine end-of-file (MPV_END_FILE_REASON_EOF) — never
    /// for stop/quit during teardown, which would emit spurious end events.
    /// `loadGeneration` names the load whose file ended.
    func rendererDidReachEnd(_ renderer: MPVLayerRenderer, loadGeneration: UInt)
    /// mpv gave up on the file of the load `loadGeneration` names (see `MpvLoadFailure`).
    func renderer(_ renderer: MPVLayerRenderer, didFailToLoad message: String, loadGeneration: UInt)
}

/// MPV player using vo_avfoundation for video output.
/// This renders video directly to AVSampleBufferDisplayLayer for PiP support.
final class MPVLayerRenderer {
    enum RendererError: Error {
        case mpvCreationFailed
        case mpvInitialization(Int32)
    }
    
    private let displayLayer: AVSampleBufferDisplayLayer
    private let queue: DispatchQueue
    private let stateQueue = DispatchQueue(label: "mpv.avfoundation.state", attributes: .concurrent)

    // Key to identify if we're on the mpv queue (to avoid deadlock in stop())
    private static let queueKey = DispatchSpecificKey<Bool>()

    // Key to identify if we're already on stateQueue. deinit can run ON a
    // stateQueue worker: when an async barrier block holding the last strong
    // reference to self is released while the lane drains, deinit → stop() →
    // isStopping would stateQueue.sync onto the queue this thread already
    // owns, and libdispatch traps that as EXC_BREAKPOINT. The weak captures
    // in the async setters prevent that ownership, and the accessors below
    // read the backing field directly when already on the queue as a second
    // line of defence.
    private static let stateQueueKey = DispatchSpecificKey<Bool>()

    private var isOnStateQueue: Bool {
        DispatchQueue.getSpecific(key: Self.stateQueueKey) == true
    }
    
    private var mpv: OpaquePointer?

    // The style remains unmodified by zoom. These values belong to the mpv
    // queue; only screen geometry is captured from Core Animation on main.
    private var subtitleStyle = SubtitleLayout()
    private var subtitleViewport = CGSize.zero
    private var subtitleCanvas = CGSize.zero
    private var subtitleFill = false
    private var subtitleASSMetadata: String?
    private var subtitleASSLayout: ASSSubtitleLayout?
    private var subtitleASSOverrides: [String] = []
    private static let compositesSubtitles: Bool = {
        #if os(tvOS) || targetEnvironment(simulator)
        return false
        #else
        return true
        #endif
    }()
    
    private var pendingExternalSubtitles: [String] = []
    private let subtitleDirectory = FileManager.default.temporaryDirectory
        .appendingPathComponent("mpv-subtitles-\(UUID().uuidString)", isDirectory: true)
    private var subtitleSession: URLSession?
    private var subtitleLocalToOriginalURL: [String: String] = [:]
    private var activeVideoHeaders: [String: String]?
    private var pendingInitialSubtitleId: Int?
    private var subtitleSelectionGeneration: UInt = 0
    private var initialSubtitleSelectionGeneration: UInt = 0
    private var pendingInitialSubtitlesGeneration: UInt?
    private var initialAudioId: Int?
    
    private var _isRunning = false
    private var _isStopping = false
    private var _requestedLoadGeneration: UInt = 0
    private var _isMuted = false
    private var routeChangeObserver: NSObjectProtocol?

    private var isRunning: Bool {
        get {
            if isOnStateQueue { return _isRunning }
            return stateQueue.sync { _isRunning }
        }
        set { stateQueue.async(flags: .barrier) { [weak self] in self?._isRunning = newValue } }
    }

    private var isStopping: Bool {
        get {
            if isOnStateQueue { return _isStopping }
            return stateQueue.sync { _isStopping }
        }
        set {  // Must be sync for stop() to work
            if isOnStateQueue {
                _isStopping = newValue
                return
            }
            stateQueue.sync(flags: .barrier) { _isStopping = newValue }
        }
    }

    private var requestedLoadGeneration: UInt {
        get {
            if isOnStateQueue { return _requestedLoadGeneration }
            return stateQueue.sync { _requestedLoadGeneration }
        }
        set {
            if isOnStateQueue {
                _requestedLoadGeneration = newValue
                return
            }
            stateQueue.sync(flags: .barrier) { _requestedLoadGeneration = newValue }
        }
    }

    /// Retained across mpv re-creation; see setMute. Sync setter like
    /// isStopping: start() reads it on the render queue right after setMute
    /// writes it from the JS thread, so an async barrier could hand the fresh
    /// handle a stale value and leave playback audible.
    private var isMuted: Bool {
        get { stateQueue.sync { _isMuted } }
        set { stateQueue.sync(flags: .barrier) { _isMuted = newValue } }
    }
    
    // Display layer recovery (see recoverDisplayLayer)
    private var statusObservation: NSKeyValueObservation?
    private var lifecycleObservers: [NSObjectProtocol] = []
    /// Set by the engine: picture in picture shows the layer while the app is away.
    var pictureInPicture: () -> LayerVisibility.PictureInPicture = { .off }
    #if os(iOS)
    /// Main thread: AVKit's scene for the picture in picture window. It is never
    /// in connectedScenes; its own notifications name it (notePictureInPictureScene).
    private weak var pictureInPictureScene: UIScene?
    /// Main thread: the last frame the layer showed, kept while nothing can show
    /// the picture (LastFrameCover). The retained buffer is not reused by the
    /// decoder's pool.
    private var lastFrameCover = LastFrameCover(keepsDeselectedVideo: false)
    private var keptFrame: CVPixelBuffer?
    /// When the layer could be seen again with the cover up, for the removal log.
    private var coverWaitStart: TimeInterval = 0
    private var coverLayer: CALayer?
    /// The layer's isReadyForDisplay notification, observed while a cover is up.
    private var readyObserver: NSObjectProtocol?
    private var coverBackstop: DispatchWorkItem?
    #endif
    /// Main thread: the layer was flushed while paused and holds no frame
    /// (DisplayLayerRecovery.flushAndRedraw), until it can be seen next.
    private var pausedFrameFlushed = false
    /// Main thread: flushes not yet written to the log, and when the last line was.
    private var unloggedFlushes = 0
    private var lastFlushLog: CFTimeInterval = 0
    /// Counts the times the layer was found visible, so a hide queued before
    /// one can tell it is stale. Written on main, read on the mpv queue.
    private var _visibleGeneration = 0
    private var visibleGeneration: Int {
        get { stateQueue.sync { _visibleGeneration } }
        set { stateQueue.sync(flags: .barrier) { _visibleGeneration = newValue } }
    }
    private var _decoderResetBudget = DecoderResetBudget()
    private var decoderResetBudget: DecoderResetBudget {
        get { stateQueue.sync { _decoderResetBudget } }
        set { stateQueue.sync(flags: .barrier) { _decoderResetBudget = newValue } }
    }

    /// The hwdec mode this renderer was configured with in `start()`. Recovery
    /// restores exactly this instead of `auto`, so a device that was told to
    /// software-decode never gets silently promoted back to VideoToolbox.
    private var configuredHwdec = "videotoolbox"

    #if os(iOS)
    /// Mutated only on the mpv queue.
    private var videoToolboxRecovery = VideoToolboxRecovery()
    /// Mutated only on the mpv queue; replaced by every start().
    private var unseenVideo = UnseenVideo(keepsDeselectedVideo: false)
    #endif

    weak var delegate: MPVLayerRendererDelegate?
    
    // Thread-safe state for playback
    private var _cachedDuration: Double = 0
    private var _cachedPosition: Double = 0
    private var _cachedCacheSeconds: Double = 0
    private var _isPaused: Bool = true
    private var _playbackSpeed: Double = 1.0
    private var _isReadyToSeek: Bool = false
    private var _isSeeking: Bool = false
    /// Queue-confined: loads whose file mpv has not started yet, oldest first.
    /// The playlist entry mpv made for each comes with the loadfile reply,
    /// ahead of its MPV_EVENT_START_FILE. A load replaced before mpv got to its
    /// file never starts, so a start is matched by its entry, not by order.
    private var pendingLoads: [(generation: UInt, entryId: Int64?)] = []
    private var latestLoadGeneration: UInt = 0
    private var activeLoadGeneration: UInt = 0
    private var activeVideoURL: URL?
    private var activeLoadUsedCachedCaFile = false
    private var activeLoadCaAnchors: [Data] = []
    private var activeLoadTlsRetryAttempted = false
    /// Position updates dropped while a load waits for its file; logged at START_FILE.
    private var skippedReplacedFileUpdates = 0
    /// Queue-confined: whether the file the latest load() asked for is a live stream.
    private var currentIsLive = false
    /// `Deinterlace on/off` lines already written for this file, read and written on `queue`.
    private var deinterlaceLog = DeinterlaceLog()
    private var displayCriteriaDetector = DisplayCriteriaDetector()

    /// From load() until mpv starts that file, time-pos, duration and the
    /// paused clock still describe the file being replaced. Kept out of the
    /// cache load() seeded and away from the delegate: JS reports the first
    /// position after the swap at once, under the new item, and a stale one
    /// near the end of the old file marks the new item played.
    private var isLoadPending: Bool { activeLoadGeneration != latestLoadGeneration }
    /// Queue-confined: whether the current load has played yet, and whether
    /// the player reads as loading. Until the load plays, it reads as loading
    /// and its time-pos is not reported.
    private var playbackStart = MpvPlaybackStart()

    // Progress update throttling - CRITICAL for performance!
    // DO NOT REMOVE THIS THROTTLE - it is essential for battery life and CPU efficiency.
    //
    // Without throttling, time-pos fires every video frame (24+ times/sec at 24fps).
    // Each update crosses the React Native JS bridge, which is expensive on mobile.
    // Even if the JS side does nothing, 24+ bridge calls/sec wastes CPU and battery.
    //
    // Throttling to 1 update/sec during normal playback is sufficient for:
    // - Progress bar updates (users can't perceive 1-second granularity)
    // - Playback position tracking
    // - Any JS-side logic that needs current position
    //
    // During seeking, we bypass the throttle for responsive scrubbing.
    // This optimization reduced CPU usage by ~50% for downloaded file playback.
    private var lastProgressUpdateTime: CFAbsoluteTime = 0
    
    // Thread-safe accessors
    private var cachedDuration: Double {
        get { stateQueue.sync { _cachedDuration } }
        set { stateQueue.async(flags: .barrier) { [weak self] in self?._cachedDuration = newValue } }
    }
    private var cachedPosition: Double {
        get { stateQueue.sync { _cachedPosition } }
        set { stateQueue.async(flags: .barrier) { [weak self] in self?._cachedPosition = newValue } }
    }
    private var cachedCacheSeconds: Double {
        get { stateQueue.sync { _cachedCacheSeconds } }
        set { stateQueue.async(flags: .barrier) { [weak self] in self?._cachedCacheSeconds = newValue } }
    }
    private var isPaused: Bool {
        get { stateQueue.sync { _isPaused } }
        set { stateQueue.async(flags: .barrier) { [weak self] in self?._isPaused = newValue } }
    }
    private var playbackSpeed: Double {
        get { stateQueue.sync { _playbackSpeed } }
        set { stateQueue.async(flags: .barrier) { [weak self] in self?._playbackSpeed = newValue } }
    }
    private var isReadyToSeek: Bool {
        get { stateQueue.sync { _isReadyToSeek } }
        set { stateQueue.async(flags: .barrier) { [weak self] in self?._isReadyToSeek = newValue } }
    }
    private(set) var isSeeking: Bool {
        get { stateQueue.sync { _isSeeking } }
        set { stateQueue.async(flags: .barrier) { [weak self] in self?._isSeeking = newValue } }
    }
    
    var isPausedState: Bool {
        return isPaused
    }
    
    init(displayLayer: AVSampleBufferDisplayLayer) {
        self.displayLayer = displayLayer
        self.queue = DispatchQueue(label: "mpv.avfoundation", qos: .userInitiated)
        queue.setSpecific(key: Self.queueKey, value: true)
        stateQueue.setSpecific(key: Self.stateQueueKey, value: true)
    }

    /// The layer's failures, and the moments the layer may come back to the
    /// screen. Armed by every start(): stop() disarms it. Both the app's and any
    /// scene's notifications: the layer's own scene decides (isLayerVisible), and
    /// a scene can change while the app stays active.
    private func observeDisplayLayer() {
        statusObservation = displayLayer.observe(\.status, options: [.new]) { [weak self] _, _ in
            // KVO fires on the thread that failed the layer; the app's state is read on main.
            DispatchQueue.main.async { self?.recoverDisplayLayer() }
        }
        let center = NotificationCenter.default
        var shownNames = [UIApplication.didBecomeActiveNotification, UIScene.didActivateNotification]
        #if os(iOS)
        // The picture in picture window's scene may stay inactive after a lock.
        shownNames.append(UIScene.willEnterForegroundNotification)
        #endif
        for name in shownNames {
            lifecycleObservers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                #if os(iOS)
                self?.notePictureInPictureScene(note)
                #endif
                self?.layerSceneNotification(note)
            })
        }
        #if os(iOS)
        lifecycleObservers.append(center.addObserver(forName: UIScene.willDeactivateNotification, object: nil, queue: .main) { [weak self] note in
            self?.sceneWillDeactivate(note)
        })
        for name in [UIApplication.didEnterBackgroundNotification, UIScene.didEnterBackgroundNotification] {
            lifecycleObservers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                self?.notePictureInPictureScene(note)
                self?.layerMayBeHidden()
            })
        }
        #endif
    }

    /// Main thread: a foreground notification. A scene may still read background
    /// while its willEnterForeground is posted, so that notification counts it as
    /// foreground inactive: the track comes back as the slide starts, not at the
    /// activation, which the picture in picture window's scene may never reach
    /// after a lock. Only the scene that would show the layer matters.
    private func layerSceneNotification(_ note: Notification) {
        var enteringScene: UIScene?
        #if os(iOS)
        if note.name == UIScene.willEnterForegroundNotification,
           let scene = note.object as? UIScene {
            enteringScene = scene
        }
        #endif
        layerMayBeVisible(enteringScene: enteringScene)
    }

    #if os(iOS)
    private static let pictureInPictureSceneRole = "PGPictureInPictureSceneSessionRole"

    /// Main thread: keeps the picture in picture scene a notification names,
    /// before the same observer asks whether the layer can be seen.
    private func notePictureInPictureScene(_ note: Notification) {
        guard let scene = note.object as? UIScene,
              scene.session.role.rawValue == Self.pictureInPictureSceneRole
        else { return }
        pictureInPictureScene = scene
    }

    /// Main thread: a new window opens. The last one's scene may still be around,
    /// in the background, and says nothing about this one; until a notification
    /// names the new scene the window is taken as shown (LayerVisibility).
    func pictureInPictureWillStart() {
        pictureInPictureScene = nil
    }
    #endif

    /// Main thread. See LayerVisibility.
    /// `enteringScene`: the scene a willEnterForeground names; it counts as at
    /// least foreground inactive.
    private func isLayerVisible(enteringScene: UIScene? = nil) -> Bool {
        #if os(iOS)
        let pictureInPictureSceneState = pictureInPictureScene.map { Self.sceneState($0, entering: enteringScene) }
        #else
        let pictureInPictureSceneState: LayerVisibility.SceneState? = nil
        #endif
        var layerSceneState: LayerVisibility.SceneState?
        if let window = (displayLayer.superlayer?.delegate as? UIView)?.window {
            if let scene = window.windowScene {
                layerSceneState = Self.sceneState(scene, entering: enteringScene)
            } else {
                switch UIApplication.shared.applicationState {
                case .active: layerSceneState = .foregroundActive
                case .inactive: layerSceneState = .foregroundInactive
                default: layerSceneState = .background
                }
            }
        }
        return LayerVisibility.isVisible(
            pictureInPicture: pictureInPicture(),
            pictureInPictureScene: pictureInPictureSceneState,
            layerScene: layerSceneState)
    }

    private static func sceneState(_ scene: UIScene, entering: UIScene?) -> LayerVisibility.SceneState {
        switch scene.activationState {
        case .foregroundActive: return .foregroundActive
        case .foregroundInactive: return .foregroundInactive
        default: return scene === entering ? .foregroundInactive : .background
        }
    }

    /// Main thread: an activation, picture in picture starting, the phone
    /// unlocking or the player view joining a window may have brought the layer
    /// back. A flush deferred while nothing showed the layer runs here, and the
    /// picture comes back: a track turned off while nothing showed it is
    /// selected again, and a frame flushed while paused is drawn again
    /// (UnseenVideo). Neither seeks, so the sound and the clock are not moved.
    func layerMayBeVisible(enteringScene: UIScene? = nil) {
        recoverDisplayLayer(enteringScene: enteringScene)
        #if os(iOS)
        guard isRunning, !isStopping, isLayerVisible(enteringScene: enteringScene) else { return }
        coverLayerMayCome()
        let redraw = pausedFrameFlushed
        pausedFrameFlushed = false
        visibleGeneration += 1
        queue.async { [weak self] in
            guard let self, !self.isStopping, let handle = self.mpv else { return }
            if self.unseenVideo.shown() {
                // The track opens a new decoder, which asks for VideoToolbox
                // again; a wake retry would reopen it a second time.
                self.videoToolboxRecovery.cancelWake(.foreground)
                Logger.shared.log("Video track on: the picture can be seen again", type: "Info")
                // The app never picks a video track, so "auto" is the track mpv
                // had chosen, and leaves the selection automatic for the next file.
                self.commandSync(handle, ["set", "vid", "auto"])
                return
            }
            guard redraw, self.unseenVideo.redrawsPausedFrame(
                videoSelected: self.isTrackSelected("vid", on: handle), paused: self.isPaused)
            else { return }
            Logger.shared.log("Display layer flushed while paused: drawing the paused frame again", type: "Info")
            self.commandSync(handle, ["set", "vid", "no"])
            self.commandSync(handle, ["set", "vid", "auto"])
        }
        #endif
    }

    #if os(iOS)
    /// Main thread: the player's scene went to the background, picture in
    /// picture stopped or failed to start, its window hid as the phone locked,
    /// or a load opened. With nothing able to show the picture, the video track
    /// goes off and only the sound plays (UnseenVideo).
    func layerMayBeHidden() {
        guard isRunning, !isStopping, !isLayerVisible(), let handle = mpv else { return }
        showLastFrameCover()
        let generation = visibleGeneration
        queue.async { [weak self] in
            // stop() then start() (next item on the same view) assigns a new
            // handle at once but resets unseenVideo later on this queue; a hide
            // asked of the old handle must not reach the new one, or the reset
            // would leave its video off with nothing to turn it on.
            // The picture was seen again while this waited: the shown() queued
            // behind it would only turn the track back on after a decoder rebuild.
            guard let self, !self.isStopping, self.mpv == handle,
                  self.visibleGeneration == generation,
                  self.unseenVideo.hidden(
                    videoSelected: self.isTrackSelected("vid", on: handle),
                    audioSelected: self.isTrackSelected("aid", on: handle))
            else { return }
            Logger.shared.log("Video track off: nothing can show the picture", type: "Info")
            self.commandSync(handle, ["set", "vid", "no"])
        }
    }

    // MARK: Last frame cover (see LastFrameCover)

    /// Main thread: a scene is about to deactivate. The layer shows the picture
    /// now, but didEnterBackground comes later (about 0.8 s on iOS 27) and the
    /// video keeps playing behind the sliding Notification Center meanwhile, so
    /// this image is only the fallback: showLastFrameCover takes a fresher one.
    /// Only the layer's own scene counts, and an inactive one too: the
    /// notification may arrive after the state changed.
    ///
    /// displayedPixelBuffer() is used only to take the image for the cover. It
    /// returns a new object on every call and cycles through a pool of surfaces,
    /// so its identity says nothing about whether a frame is new; the cover's
    /// removal follows isReadyForDisplay instead.
    private func sceneWillDeactivate(_ note: Notification) {
        guard #available(iOS 17.4, *), isRunning, !isStopping,
              let scene = note.object as? UIScene,
              scene === (displayLayer.superlayer?.delegate as? UIView)?.window?.windowScene
        else { return }
        guard lastFrameCover.shouldCapture(pictureInPicture: pictureInPicture(), visible: true) else { return }
        keptFrame = displayLayer.sampleBufferRenderer.displayedPixelBuffer()
    }

    /// Main thread, nothing can show the picture: the layer's current frame goes
    /// over the emptied layer, falling back to the one kept at willDeactivate when
    /// the layer has none. The kept one is up to a second old; covering with it
    /// makes the picture jump back (jerk) under the Notification Center.
    private func showLastFrameCover() {
        guard lastFrameCover.keepsDeselectedVideo else { return }
        // Hidden again during a wait: that wait and its backstop end here.
        endCoverWait()
        if #available(iOS 17.4, *), let current = displayLayer.sampleBufferRenderer.displayedPixelBuffer() {
            keptFrame = current
        }
        guard lastFrameCover.show(pictureInPicture: pictureInPicture(), visible: false, hasFrame: keptFrame != nil),
              let keptFrame
        else { return }
        let cover = coverLayer ?? CALayer()
        coverLayer = cover
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        cover.zPosition = 1
        cover.contents = keptFrame
        if #available(iOS 17.0, *) {
            // Or Core Animation shows an HDR frame in SDR.
            cover.wantsExtendedDynamicRangeContent = displayLayer.wantsExtendedDynamicRangeContent
        }
        if cover.superlayer !== displayLayer { displayLayer.addSublayer(cover) }
        CATransaction.commit()
        layoutLastFrameCover()
        Logger.shared.log("Last frame cover on", type: "Info")
    }

    /// Main thread: the cover fills the display layer the way the video does. A
    /// sublayer does not follow its parent's bounds, so every layout asks: the
    /// phone may be turned while the cover is up.
    private func layoutLastFrameCover() {
        guard let cover = coverLayer else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        cover.frame = displayLayer.bounds
        cover.contentsGravity = displayLayer.videoGravity == .resizeAspectFill ? .resizeAspectFill : .resizeAspect
        CATransaction.commit()
    }

    /// Main thread: the layer can be seen again. With a cover up it goes at once
    /// when the layer is ready for display (the track stayed on and nothing
    /// failed, so the layer still shows a valid frame), else when the layer
    /// becomes ready, or after the backstop; without one, the kept frame is not
    /// needed.
    private func coverLayerMayCome() {
        guard #available(iOS 17.4, *), pictureInPicture() == .off else {
            dropLastFrameCover()
            return
        }
        layoutLastFrameCover()
        switch lastFrameCover.visibleAgain(readyForDisplay: displayLayer.isReadyForDisplay) {
        case .noCover:
            keptFrame = nil
        case .lift(let removal):
            logCoverOff(removal)
            dropLastFrameCover()
        case .keepWaiting:
            break
        case .wait(let wait):
            endCoverWait()
            coverWaitStart = CACurrentMediaTime()
            readyObserver = NotificationCenter.default.addObserver(
                forName: .AVSampleBufferDisplayLayerReadyForDisplayDidChange,
                object: displayLayer, queue: .main
            ) { [weak self] _ in
                self?.liftCoverIfReady()
            }
            let backstop = DispatchWorkItem { [weak self] in
                guard let self, let removal = self.lastFrameCover.backstopElapsed(wait: wait) else { return }
                self.logCoverOff(removal)
                self.dropLastFrameCover()
            }
            coverBackstop = backstop
            DispatchQueue.main.asyncAfter(deadline: .now() + LastFrameCover.backstop, execute: backstop)
            // mpv's output thread may have made the layer ready between the
            // question above and the observer, with nobody listening.
            liftCoverIfReady()
        }
    }

    @available(iOS 17.4, *)
    private func liftCoverIfReady() {
        guard let removal = lastFrameCover.readyForDisplayChanged(displayLayer.isReadyForDisplay) else { return }
        logCoverOff(removal)
        dropLastFrameCover()
    }

    /// Main thread: stop waiting for the layer, keeping the cover itself.
    private func endCoverWait() {
        if let readyObserver { NotificationCenter.default.removeObserver(readyObserver) }
        readyObserver = nil
        coverBackstop?.cancel()
        coverBackstop = nil
    }

    private func logCoverOff(_ removal: LastFrameCover.Removal) {
        switch removal {
        case .readyForDisplay:
            let ms = Int((CACurrentMediaTime() - coverWaitStart) * 1000)
            Logger.shared.log("Last frame cover off: ready for display after \(ms) ms", type: "Info")
        case .backstop:
            Logger.shared.log("Last frame cover off: backstop", type: "Info")
        case .layerStillShows:
            Logger.shared.log("Last frame cover off: the layer still shows a frame", type: "Info")
        }
    }

    /// Main thread: a load, a stop, picture in picture, or the end of the wait.
    private func dropLastFrameCover() {
        endCoverWait()
        if let cover = coverLayer {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            cover.removeFromSuperlayer()
            CATransaction.commit()
        }
        coverLayer = nil
        keptFrame = nil
        lastFrameCover.clear()
    }

    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    /// mpv queue. `property`: `vid` or `aid`.
    private func isTrackSelected(_ property: String, on handle: OpaquePointer) -> Bool {
        guard let track = getStringProperty(handle: handle, name: property) else { return false }
        return track != "no"
    }
    #endif

    /// Main thread. Flushes a layer iOS interrupted, as Apple documents and VLC
    /// and WebKit do; see DisplayLayerRecovery. Resetting mpv's decoder instead
    /// cleared such a layer only when the switch changed the frame format (the
    /// VO's reconfiguration flushes it), so the picture froze, the sound went
    /// on, and only a seek brought it back.
    private func recoverDisplayLayer(enteringScene: UIScene? = nil) {
        guard isRunning, !isStopping else { return }
        let action = DisplayLayerRecovery.action(
            failed: displayLayer.status == .failed,
            requiresFlush: displayLayer.requiresFlushToResumeDecoding,
            visible: isLayerVisible(enteringScene: enteringScene),
            paused: isPaused)
        let error = (displayLayer.error as NSError?).map { "\($0.domain)/\($0.code)" } ?? "no error"
        switch action {
        case .none:
            return
        case .flush, .flushAndRedraw:
            // While iOS still withholds the resources the next frame fails the
            // layer again and it asks again: one line per 5 seconds of those.
            unloggedFlushes += 1
            let now = CACurrentMediaTime()
            if now - lastFlushLog >= 5 {
                Logger.shared.log(
                    "Display layer interrupted (\(error)): flushed (\(unloggedFlushes) flush(es) since the last line)",
                    type: "Warn")
                lastFlushLog = now
                unloggedFlushes = 0
            }
            if #available(iOS 18.0, tvOS 17.0, *) {
                displayLayer.sampleBufferRenderer.flush()
            } else {
                displayLayer.flush()
            }
            // Drawn at the next moment the layer can be seen, never from here:
            // while iOS still withholds the resources the redrawn frame would
            // fail the layer again, and the next flush would redraw again.
            if action == .flushAndRedraw { pausedFrameFlushed = true }
        case .flushWhenVisible:
            Logger.shared.log(
                "Display layer interrupted (\(error)) with nothing on screen: flushed once it can be seen",
                type: "Info")
        case .resetDecoder:
            Logger.shared.log(
                "Display layer failed (\(error)) without asking for a flush: resetting the decoder",
                type: "Warn")
            queue.async { [weak self] in
                // The layer may already have recovered before the queued reset runs.
                guard let self, self.displayLayer.status == .failed else { return }
                self.performDecoderReset()
            }
        }
    }

    /// For a failure no flush clears (see recoverDisplayLayer).
    ///
    /// Bounded on purpose. The reset re-enables hardware decoding, so if the
    /// layer failed *because* the codec has no hardware decoder on this device
    /// (AV1 on any current Apple TV, for instance), the retry reproduces the
    /// exact failure and the KVO observer fires again — an unbounded loop that
    /// presents as a permanent hang rather than an error. The last reset of a
    /// run leaves mpv on software decoding, which at worst plays badly instead
    /// of not at all, and the run's budget then refuses later failures of the
    /// file. A run ends once VideoToolbox has decoded for a while, which a
    /// screen lock in PiP is preceded by (see `DecoderResetBudget`). The budget
    /// is reset per loaded file in `load()`.
    private func performDecoderReset() {
        guard let handle = mpv else { return }

        var budget = decoderResetBudget
        guard let reset = budget.take(at: ProcessInfo.processInfo.systemUptime) else {
            Logger.shared.log(
                "Display layer failed again with the decoder resets spent; staying on software decoding",
                type: "Warn"
            )
            return
        }
        decoderResetBudget = budget

        #if os(iOS)
        videoToolboxRecovery.displayResetStarted(at: ProcessInfo.processInfo.systemUptime)
        #endif
        Logger.shared.log(
            "Display layer failed; decoder reset \(reset.attempt)/\(DecoderResetBudget.resetsPerRun)\(reset.isLast ? ", staying on software decoding" : "") (status=\(displayLayer.status.rawValue), requiresFlush=\(displayLayer.requiresFlushToResumeDecoding))",
            type: "Info"
        )
        commandSync(handle, ["set", "hwdec", "no"])

        // The last reset stays on software decoding rather than handing the
        // same unsupported stream back to VideoToolbox one more time.
        if !reset.isLast {
            commandSync(handle, ["set", "hwdec", configuredHwdec])
        }
    }

    /// Gives the layer a new run of decoder resets. Called when the
    /// app comes back to the foreground: iOS fails the layer when decoding is not
    /// allowed (Apple, AVSampleBufferVideoRenderer.requiresFlushToResumeDecoding),
    /// so failures from a locked or backgrounded device say nothing about the
    /// stream, and each lock would otherwise spend the budget meant for a codec
    /// the hardware cannot decode, leaving the file on software decoding.
    /// Queued behind any reset in flight, which reads and writes the budget in
    /// two steps and would otherwise overwrite the refill.
    func resetDecoderRecoveryBudget() {
        queue.async { [weak self] in
            guard let self else { return }
            var budget = self.decoderResetBudget
            budget.startNewRun()
            self.decoderResetBudget = budget
        }
    }

    #if os(iOS)
    func retryVideoToolboxAfterWake(_ context: VideoToolboxRecovery.Wake) {
        queue.async { [weak self] in
            guard let self, !self.isStopping, !self.isLoadPending, let handle = self.mpv else { return }
            var paused: Int32 = 0
            guard self.getProperty(handle: handle, name: "pause", format: MPV_FORMAT_FLAG, value: &paused) >= 0
            else { return }
            self.videoToolboxRecovery.wake(context, at: ProcessInfo.processInfo.systemUptime, paused: paused != 0)
            self.refreshVideoToolboxRecovery(handle)
        }
    }

    func cancelVideoToolboxWakeRetry(_ context: VideoToolboxRecovery.Wake) {
        queue.async { [weak self] in self?.videoToolboxRecovery.cancelWake(context) }
    }

    private func refreshVideoToolboxRecovery(_ handle: OpaquePointer) {
        guard !isStopping, !isLoadPending else { return }
        let active = getStringProperty(handle: handle, name: "hwdec-current")
        // mpv keeps its pause state across a load and sends no event for it, and a
        // decoder change can arrive before the pause notification. Read it with the
        // sample: paused time must not start the settling clock, and a pending wake
        // must not retry while playback is paused.
        let now = ProcessInfo.processInfo.systemUptime
        var paused: Int32 = 0
        let pauseKnown = getProperty(handle: handle, name: "pause", format: MPV_FORMAT_FLAG, value: &paused) >= 0
        if pauseKnown {
            videoToolboxRecovery.playbackPauseChanged(paused != 0, at: now)
        }
        videoToolboxRecovery.observe(active: active)
        if let active {
            var budget = decoderResetBudget
            if pauseKnown {
                budget.playbackPauseChanged(paused != 0, at: now)
            }
            budget.observeDecoder(
                hardware: VideoToolboxRecovery.isVideoToolbox(active),
                at: ProcessInfo.processInfo.systemUptime
            )
            decoderResetBudget = budget
        }
        // Wait while a failed layer goes to the decoder reset, which restores the
        // decoder itself (DisplayLayerRecovery.resetDecoder). A layer that only
        // asks for a flush leaves the decoder to this retry, whose reinitializing
        // seek flushes the layer as well.
        let awaitsDecoderReset = displayLayer.status == .failed && !displayLayer.requiresFlushToResumeDecoding
        guard active == "no", !awaitsDecoderReset else { return }

        // mpv seeks to rebuild the decoder's reference frames. Leave non-seekable
        // streams, such as some Live TV sources, on mpv's software fallback.
        var seekable: Int32 = 0
        guard getProperty(handle: handle, name: "seekable", format: MPV_FORMAT_FLAG, value: &seekable) >= 0,
              seekable != 0,
              let mode = videoToolboxRecovery.retryMode(
                requested: getStringProperty(handle: handle, name: "hwdec"),
                active: active,
                at: ProcessInfo.processInfo.systemUptime
              )
        else { return }

        Logger.shared.log("VideoToolbox: retrying after iOS playback resumed", type: "Info")
        // mpv's fallback leaves the requested hwdec unchanged. Toggle it so
        // mpv reinitializes the decoder, with software fallback still enabled.
        commandSync(handle, ["set", "hwdec", "no"])
        commandSync(handle, ["set", "hwdec", mode])
    }

    /// SpringBoard can leave mpv's OSD stale even when video resumes.
    func restoreSubtitlesAfterForeground() {
        guard isRunning, !isStopping, let expectedHandle = mpv else { return }
        syncSubtitleLayerFrame()
        queue.async { [weak self] in
            guard let self, self.mpv == expectedHandle, !self.isStopping else { return }
            var sid: Int64 = 0
            guard self.getProperty(
                handle: expectedHandle, name: "sid", format: MPV_FORMAT_INT64, value: &sid) >= 0,
                sid > 0
            else { return }
            self.commandSync(expectedHandle, ["set", "sub-visibility", "no"])
            self.commandSync(expectedHandle, ["set", "sub-visibility", "yes"])
        }
    }
    #endif
    
    deinit {
        stop()
        subtitleSession?.invalidateAndCancel()
    }
    
    func start() throws {
        guard !isRunning else { return }
        guard let handle = mpv_create() else {
            throw RendererError.mpvCreationFailed
        }
        mpv = handle
        subtitleASSMetadata = nil
        subtitleASSLayout = nil
        subtitleASSOverrides = []
        // The last handle's flush is gone with it.
        pausedFrameFlushed = false

        // Logging. Release builds used to request nothing at all, so a
        // TestFlight log could never show WHY playback failed - #1673 (silent
        // tvOS audio) went through two wrong fixes because the only evidence,
        // "unable to retrieve audio unit channel layout", never left mpv.
        // "info" is cheap (a handful of lines per file) and includes the
        // "AO: [audiounit] 48000Hz 5.1 6ch floatp" summary; what gets
        // forwarded to the app log is filtered in the MPV_EVENT_LOG_MESSAGE
        // handler.
        checkError(mpv_request_log_messages(handle, "info"))

        observeDisplayLayer()
        logAudioRoute("player start")
        routeChangeObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil
        ) { [weak self] note in
            let reason = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 0
            self?.logAudioRoute("route change, reason=\(reason)")
        }

        // https certificates are checked from the start; each load then names
        // the CAs iOS trusts for its server.
        _ = MpvTlsOptions.apply(caFile: nil, { mpv_set_option_string(handle, $0, $1) }) { Logger.shared.log($0, type: "Warn") }

        // Pass the AVSampleBufferDisplayLayer to mpv via --wid
        // The vo_avfoundation driver expects this. It does not retain the
        // layer; stop() keeps it alive until the handle is destroyed.
        let layerPtrInt = Int(bitPattern: Unmanaged.passUnretained(displayLayer).toOpaque())
        var displayLayerPtr = Int64(layerPtrInt)
        checkError(mpv_set_option(handle, "wid", MPV_FORMAT_INT64, &displayLayerPtr))

        // Use AVFoundation video output - required for PiP support
        checkError(mpv_set_option_string(handle, "vo", "avfoundation"))

        // Composite OSD mode - renders subtitles directly onto video frames using GPU.
        // CRITICAL: Must be set immediately after vo=avfoundation, before hwdec options.
        // Moving this elsewhere causes tvOS to freeze when exiting the player.
        // tvOS: "no" (breaks subtitle rendering; note: subtitle styling won't work).
        // Simulator: "no" (no VideoToolbox support).
        // iOS device: "yes" for PiP subtitle support.
        checkError(mpv_set_option_string(handle, "avfoundation-composite-osd", Self.compositesSubtitles ? "yes" : "no"))

        // Hardware decoding with VideoToolbox
        // On simulator, use software decoding since VideoToolbox is not available
        // On device, use VideoToolbox with software fallback enabled
        #if targetEnvironment(simulator)
        configuredHwdec = "no"
        #else
        configuredHwdec = "videotoolbox"
        #endif
        checkError(mpv_set_option_string(handle, "hwdec", configuredHwdec))
        checkError(mpv_set_option_string(handle, "hwdec-codecs", "all"))
        checkError(mpv_set_option_string(handle, "hwdec-software-fallback", "yes"))
        #if os(iOS)
        // Keeps a deselected video track's packets cached, so the track turned
        // off while nothing shows the picture comes back from the cache (see
        // UnseenVideo). Only an MPVKit carrying that patch knows the option; any
        // other refuses it, and the track then stays on as it always did.
        let keepsDeselectedVideo = mpv_set_option_string(handle, "demuxer-keep-unselected-video", "yes") >= 0
        if !keepsDeselectedVideo {
            Logger.shared.log(
                "mpv has no demuxer-keep-unselected-video: video keeps decoding while nothing shows it",
                type: "Info")
        }
        lastFrameCover = LastFrameCover(keepsDeselectedVideo: keepsDeselectedVideo)
        queue.async { [weak self] in
            self?.unseenVideo = UnseenVideo(keepsDeselectedVideo: keepsDeselectedVideo)
        }
        #endif
        // The avfoundation output draws decoder frames as they come, so interlaced video
        // combs. mpv's own filter chain runs in front of the output and, in auto mode,
        // only touches frames flagged interlaced. It downloads VideoToolbox frames itself.
        checkError(mpv_set_option_string(handle, "deinterlace", "auto"))

        // HDR passthrough - signal content colorspace to display system
        // This prevents tone-mapping and allows HDR content to pass through
        #if os(tvOS)
        checkError(mpv_set_option_string(handle, "target-colorspace-hint", "yes"))
        #endif

        // Audio output: pin tvOS to audiounit. Do NOT reach for the
        // avfoundation AO here - it is a macOS-oriented driver, and the audio
        // clock it hands mpv is what video timing is scheduled against:
        //
        //   ao_read_data(ao, data, n, end_time_av - cur_time_av + cur_time_mp + dt, ...)
        //
        // That anchor is polled off [AVSampleBufferRenderSynchronizer currentTime]
        // and carries no device-latency term at all. On a real Apple TV the HDMI
        // route adds tens of ms of unmodelled output latency and currentTime is
        // coarse, so the anchor is both offset and noisy at the feed rate
        // (samplerate/10, ~100ms chunks) - video stalls, stutters, then jumps on
        // the correction. audiounit instead anchors off the hardware
        // AudioTimeStamp per render callback plus AVAudioSession output latency,
        // which is stable over HDMI. The simulator hides all of this: ~0 output
        // latency and a fine-grained device clock, so avfoundation looks fine
        // there and only fails on device.
        //
        // The silence #1970 was chasing (#1673) is fixed in the AO itself, not
        // by swapping AOs. On HDMI routes carrying Dolby MAT ("Continuous Audio
        // Connection" with an Atmos sink) the audio unit refuses the
        // kAudioUnitProperty_AudioChannelLayout query outright, and stock
        // ao_audiounit.m treated that as fatal ("unable to retrieve audio unit
        // channel layout") - so with audiounit pinned there was no audio output
        // at all. MPVKit 0.41.0-av4 falls back to stereo there instead, the way
        // VLC's audiounit_ios does; av3's clamp for layouts that come back with
        // labels mpv cannot map stays in as well. iOS is unchanged either way -
        // its autoprobe already picks audiounit ahead of avfoundation.
        #if os(tvOS)
        checkError(mpv_set_option_string(handle, "ao", "audiounit"))
        // Physical Apple TV HDMI latency (~79 ms) causes continuous audiounit
        // underruns with libmpv's default 0.2 s buffer.
        checkError(mpv_set_option_string(handle, "audio-buffer", "0.5"))
        #endif

        // Subtitle and audio settings
        checkError(mpv_set_option_string(mpv, "sub-scale-with-window", "no"))
        checkError(mpv_set_option_string(mpv, "sub-use-margins", "no"))
        checkError(mpv_set_option_string(mpv, "subs-match-os-language", "yes"))
        checkError(mpv_set_option_string(mpv, "subs-fallback", "yes"))
        checkError(mpv_set_option_string(mpv, "sub-vsfilter-bidi-compat", "yes"))

        // Bundled fallback fonts. Must run before mpv_initialize() — libass is
        // configured once, from the config dir mpv resolves at init time.
        setupSubtitleFonts(handle)

        // Initialize mpv
        let initStatus = mpv_initialize(handle)
        guard initStatus >= 0 else {
            throw RendererError.mpvInitialization(initStatus)
        }

        // Re-apply the retained mute flag: a fresh instance always starts
        // audible, which would contradict the state JS still holds.
        if isMuted {
            setProperty(name: "mute", value: "yes")
        }

        // Observe properties
        observeProperties()

        // Setup wakeup callback
        mpv_set_wakeup_callback(handle, { ctx in
            guard let ctx = ctx else { return }
            let instance = Unmanaged<MPVLayerRenderer>.fromOpaque(ctx).takeUnretainedValue()
            instance.processEvents()
        }, Unmanaged.passUnretained(self).toOpaque())
        isRunning = true
    }

    // MARK: - Subtitle Fonts

    /// Bundled Noto faces, and where each one plugs into libass.
    ///
    /// libass resolves every glyph through `ass_font_select`, in this order:
    ///   1. the family the subtitle asks for (an ASS `Style:` FontName) — glyph-checked
    ///   2. `--sub-font`                                                 — glyph-checked
    ///   3. the system provider's fallback (CoreText here)               — glyph-checked
    ///   4. `subfont.ttf` in mpv's config dir                            — taken BLINDLY
    ///
    /// Step 3 is the one that breaks on Apple platforms: CoreText answers with a
    /// font *name*, which libass then has to open as a *file*. Since iOS 18 the
    /// system CJK face lives in `/System/Library/PrivateFrameworks/…/PingFangUI.ttc`,
    /// which the sandbox will not open — and it uses a nonstandard `hvgl` table
    /// FreeType cannot parse regardless. With step 3 failing and nothing in step 4,
    /// CJK subtitles render as tofu boxes (issue #1789). Apple's guidance for this
    /// exact case is to ship your own font instead of reading system font files.
    ///
    /// So we fill the two slots that do not depend on CoreText:
    ///   - `<config-dir>/fonts/`     enters libass' own font DB, glyph-checked, so a
    ///                               face is only ever used for glyphs it really has
    ///   - `<config-dir>/subfont.ttf` the blind last resort — the CJK face goes here
    ///                               because it is the widest net, and libass opens
    ///                               it by path rather than reading it into memory
    ///
    /// and point `--sub-font` at the bundled Latin face so step 2 resolves
    /// deterministically instead of landing on whatever CoreText happens to pick.
    ///
    /// Android needs none of this: its libmpv builds libass with the fontconfig
    /// provider pointed at `/system/fonts`, so the device's own fonts are reachable.
    private func setupSubtitleFonts(_ handle: OpaquePointer) {
        guard let configDir = Self.mpvConfigDirectory() else { return }

        let fm = FileManager.default
        let fontsDir = configDir.appendingPathComponent("fonts", isDirectory: true)
        do {
            try fm.createDirectory(at: fontsDir, withIntermediateDirectories: true)
        } catch {
            Logger.shared.log(
                "Could not prepare subtitle font directory: \(error.localizedDescription)",
                type: "Warn"
            )
            return
        }

        // Keep libass' font DB isolated without copying 17 MB on the main thread.
        // The links are refreshed when an app update changes the bundle path.
        for name in Self.subtitleFontResources {
            Self.linkFont(named: name, at: fontsDir.appendingPathComponent(name))
        }
        Self.linkFont(
            named: Self.subtitleFallbackFontResource,
            at: configDir.appendingPathComponent("subfont.ttf")
        )

        checkError(mpv_set_option_string(handle, "config", "yes"))
        checkError(mpv_set_option_string(handle, "config-dir", configDir.path))
        checkError(mpv_set_option_string(handle, "sub-font", Self.subtitleFontFamily))
    }

    /// Faces that go into libass' font DB (`<config-dir>/fonts`).
    private static let subtitleFontResources = [
        "NotoSans-Regular.ttf",
        "NotoSansArabic-Regular.ttf",
        "NotoSansHebrew-Regular.ttf",
    ]

    /// Face linked to `<config-dir>/subfont.ttf`, libass' unconditional last resort.
    private static let subtitleFallbackFontResource = "NotoSansCJKsc-Regular.otf"

    /// Family name of `NotoSans-Regular.ttf`, used as `--sub-font`.
    private static let subtitleFontFamily = "Noto Sans"

    /// mpv `sub-font` for a subtitle font setting. "System" names the bundled
    /// default rather than writing an empty family: an empty `sub-font` drops
    /// the Latin default installed by setupSubtitleFonts and sends libass back
    /// through CoreText glyph by glyph, which is the #1789 tofu path.
    static func mpvSubtitleFont(_ font: String) -> String {
        switch font {
        case "System":
            return subtitleFontFamily
        case "sans-serif":
            return "Helvetica"
        case "serif":
            return "Georgia"
        case "monospace":
            return "Menlo"
        case "opendyslexic":
            return "OpenDyslexic"
        default:
            return font
        }
    }

    /// Writable, backup-excluded directory handed to mpv as `--config-dir`.
    private static func mpvConfigDirectory() -> URL? {
        let fm = FileManager.default
        do {
            let root = try fm.url(
                for: .cachesDirectory,
                in: .userDomainMask,
                appropriateFor: nil,
                create: true
            )
            let dir = root.appendingPathComponent("mpv", isDirectory: true)
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            return dir
        } catch {
            Logger.shared.log(
                "Could not prepare mpv cache directory: \(error.localizedDescription)",
                type: "Warn"
            )
            return nil
        }
    }

    /// Links an immutable bundled font into mpv's isolated font directory.
    private static func linkFont(named resource: String, at destination: URL) {
        let fm = FileManager.default
        let name = (resource as NSString).deletingPathExtension
        let ext = (resource as NSString).pathExtension

        guard let source = Bundle.main.url(forResource: name, withExtension: ext) else {
            Logger.shared.log("Bundled subtitle font \(resource) is missing", type: "Warn")
            return
        }

        let currentTarget = try? fm.destinationOfSymbolicLink(atPath: destination.path)
        if let currentTarget,
            URL(fileURLWithPath: currentTarget).standardizedFileURL
                == source.standardizedFileURL
        {
            return
        }

        do {
            if currentTarget != nil || fm.fileExists(atPath: destination.path) {
                try fm.removeItem(at: destination)
            }
            try fm.createSymbolicLink(at: destination, withDestinationURL: source)
        } catch {
            Logger.shared.log(
                "Could not link subtitle font \(resource): \(error.localizedDescription)",
                type: "Warn"
            )
        }
    }

    func stop() {
        if isStopping { return }
        if !isRunning, mpv == nil { return }
        isRunning = false
        isStopping = true
        requestedLoadGeneration = 0

        // Stop observing display layer status
        statusObservation?.invalidate()
        statusObservation = nil
        lifecycleObservers.forEach(NotificationCenter.default.removeObserver)
        lifecycleObservers.removeAll()
        #if os(iOS)
        onMain { [weak self] in self?.dropLastFrameCover() }
        #endif

        if let routeChangeObserver {
            NotificationCenter.default.removeObserver(routeChangeObserver)
            self.routeChangeObserver = nil
        }

        queue.async { [weak self, subtitleDirectory] in
            guard let self else {
                try? FileManager.default.removeItem(at: subtitleDirectory)
                return
            }
            self.resetSubtitleDownloads()
            self.pendingExternalSubtitles.removeAll()
            self.pendingInitialSubtitleId = nil
            self.subtitleSelectionGeneration &+= 1
            self.pendingInitialSubtitlesGeneration = nil
            self.pendingLoads.removeAll()
            self.latestLoadGeneration = 0
            self.activeLoadGeneration = 0
            self.activeVideoURL = nil
            self.activeVideoHeaders = nil
            self.activeLoadUsedCachedCaFile = false
            self.activeLoadCaAnchors = []
            self.activeLoadTlsRetryAttempted = false
            self.skippedReplacedFileUpdates = 0
        }

        // Clear wakeup callback first to stop event processing
        if let handle = mpv {
            mpv_set_wakeup_callback(handle, nil, nil)
            mpv = nil  // Clear immediately so nothing else uses it

            // Pin the display layer until this handle is fully destroyed.
            // mpv only has it as a raw pointer (start() hands it over
            // unretained through --wid, and the VO is compiled without ARC,
            // so its `__strong` ivars retain nothing), and the VO keeps
            // messaging it for as long as its thread lives: frames are
            // enqueued until the quit lands, then uninit flushes the layer on
            // the vo thread and removes the OSD sublayer on main. That
            // sublayer is owned by nothing but the display layer, so it dies
            // with it. All of this runs after stop() has returned, by which
            // time the engine and this renderer can already be deallocated,
            // and the layer with them — the VO then messages freed memory
            // (SIGSEGV in objc_msgSend, on the vo thread or on main).
            //
            // Unmanaged rather than a captured reference: closure contexts
            // are released on whichever thread finishes a block last, and
            // this can be the layer's final reference. A CALayer that has
            // been in a layer tree should be torn down on main, so the
            // release is spelled out there instead of left to that race.
            let pinnedLayer = Unmanaged.passRetained(displayLayer)

            // Quit + drain + destroy on the mpv queue WITHOUT blocking the
            // caller: stop() runs on main (dismiss/deinit), and a queue.sync
            // here can wedge behind a client call that is itself waiting out
            // vo_create — the exact watchdog cycle onQueue() documents. The
            // block deliberately captures only the raw handle and the pinned
            // layer, never self (stop() may run from deinit). Ordering on the
            // serial queue guarantees the drain runs after any still-pending
            // client calls against this handle, and terminate runs after the
            // drain.
            queue.async {
                Self.quitAndDrain(handle)
                // mpv_terminate_destroy may need the main thread for
                // AVFoundation cleanup, so keep it off this queue too.
                DispatchQueue.global(qos: .userInitiated).async {
                    // Returns only once the core has joined the vo thread,
                    // so nothing in mpv can reach the layer after this.
                    mpv_terminate_destroy(handle)
                    // async, never sync: main may be the thread waiting on us.
                    DispatchQueue.main.async {
                        pinnedLayer.release()
                    }
                }
            }
        }

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if #available(iOS 18.0, tvOS 17.0, *) {
                self.displayLayer.sampleBufferRenderer.flush(removingDisplayedImage: true, completionHandler: nil)
            } else {
                self.displayLayer.flushAndRemoveImage()
            }
        }

        isStopping = false
    }

    func load(
        url: URL,
        with preset: PlayerPreset,
        headers: [String: String]? = nil,
        startPosition: Double? = nil,
        externalSubtitles: [String]? = nil,
        initialSubtitleId: Int? = nil,
        initialAudioId: Int? = nil,
        loop: Bool = false,
        cacheEnabled: String? = nil,
        cacheSeconds: Int? = nil,
        demuxerMaxBytes: Int? = nil,
        demuxerMaxBackBytes: Int? = nil,
        isLive: Bool = false,
        loadGeneration: UInt
    ) {
        requestedLoadGeneration = loadGeneration
        #if os(iOS)
        onMain { [weak self] in
            self?.dropLastFrameCover()
            // The new file draws its own first frame.
            self?.pausedFrameFlushed = false
        }
        #endif
        queue.async { [weak self] in
            guard let self, self.requestedLoadGeneration == loadGeneration, !self.isStopping else { return }
            // Assigned on the queue, not the caller's thread: these values are
            // read by event handlers and reloads that also run on this queue.
            self.resetSubtitleDownloads()
            self.pendingExternalSubtitles = externalSubtitles ?? []
            self.latestLoadGeneration = loadGeneration
            self.playbackStart.loadRequested()
            self.activeVideoURL = url
            self.activeVideoHeaders = headers
            self.activeLoadUsedCachedCaFile = false
            self.activeLoadCaAnchors = []
            self.activeLoadTlsRetryAttempted = false
            self.pendingInitialSubtitleId = (initialSubtitleId ?? 0) > 0 ? initialSubtitleId : nil
            self.subtitleSelectionGeneration &+= 1
            self.initialSubtitleSelectionGeneration = self.subtitleSelectionGeneration
            self.pendingInitialSubtitlesGeneration = nil
            self.initialAudioId = initialAudioId
            self.currentIsLive = isLive
            self.isReadyToSeek = false
            // Fresh file, fresh recovery budget (see performDecoderReset)
            self.decoderResetBudget = DecoderResetBudget()
            DispatchQueue.main.async { [weak self] in
                guard let self, self.requestedLoadGeneration == loadGeneration else { return }
                self.delegate?.renderer(self, didChangeLoading: true, loadGeneration: loadGeneration)
            }

            // The audio session is applied off the main thread, and mpv must
            // not open its audio output before that has finished.
            PlayerAudioSession.shared.waitForPendingChanges()

            guard let handle = self.mpv, self.isCurrentLoad(loadGeneration, on: handle) else { return }

            #if os(iOS)
            // After the guard: a load superseded during the wait above must leave
            // the state alone, or `isOff` would clear while mpv keeps `vid=no`.
            let selectsVideoFirst = self.unseenVideo.loadRequested(videoAtHand: UnseenVideo.videoAtHand(
                localFile: url.isFileURL, cache: cacheEnabled, backBufferMiB: demuxerMaxBackBytes))
            #endif
            self.apply(commands: preset.commands, on: handle)
            // Stop previous playback before loading new file
            self.command(handle, ["stop"])
            #if os(iOS)
            // mpv keeps the track selection across files: a file that cannot
            // bring its video back later must not open with it off.
            if selectsVideoFirst { self.setProperty(name: "vid", value: "auto") }
            #endif
            self.updateHTTPHeaders(headers, on: handle)

            // Set looping
            self.setProperty(name: "loop-file", value: loop ? "inf" : "no")

            // Apply cache/buffer settings
            if let cacheMode = cacheEnabled {
                self.setProperty(name: "cache", value: cacheMode)
            }
            if let cacheSecs = cacheSeconds {
                self.setProperty(name: "cache-secs", value: String(cacheSecs))
            }
            if let maxBytes = demuxerMaxBytes {
                self.setProperty(name: "demuxer-max-bytes", value: "\(maxBytes)MiB")
            }
            if let maxBackBytes = demuxerMaxBackBytes {
                self.setProperty(name: "demuxer-max-back-bytes", value: "\(maxBackBytes)MiB")
            }

            self.setProperty(
                name: "start", value: mpvStartOption(startPosition: startPosition, isLive: isLive))
            // Until its playback starts the file is where it was told to
            // start. The duration event emits this cache as the position,
            // and left at 0 (or at the previous file's position) it told the
            // delegate a resumed file was at 0:00, which was then reported to
            // the server and cleared the item's resume point.
            self.cachedPosition = max(0, startPosition ?? 0)
            // Nothing of the new file is read yet. The replaced file's cache
            // drew a buffered stretch on the scrubber over the open.
            self.cachedCacheSeconds = 0
            // Set initial audio track if specified
            if let audioId = self.initialAudioId, audioId > 0 {
                self.setAudioTrack(audioId)
            }
            // Set initial subtitle track if no external subs
            if self.pendingExternalSubtitles.isEmpty {
                if let subId = initialSubtitleId {
                    self.applySubtitleTrack(subId)
                } else {
                    self.applyDisableSubtitles()
                }
            } else {
                self.applyDisableSubtitles()
            }
            let outcome = MpvTlsOptions.prepareLoad(
                of: url,
                caFile: { primary in
                    let resolution = MpvTrustAnchors.shared.caFile(for: primary)
                    self.activeLoadUsedCachedCaFile = resolution.fromCache
                    self.activeLoadCaAnchors = resolution.anchors
                    return resolution.path
                },
                isCurrent: { self.isCurrentLoad(loadGeneration, on: handle) },
                { mpv_set_property_string(handle, $0, $1) }
            ) { Logger.shared.log($0, type: "Warn") }
            switch outcome {
            case .stopped:
                Logger.shared.log("Player stopped or load superseded while the stream's server was checked: load dropped", type: "Info")
                return
            case .refused:
                self.pendingInitialSubtitlesGeneration = nil
                self.notifyLoadFailure(generation: loadGeneration)
                return
            case .proceed:
                break
            }
            let target = url.isFileURL ? url.path : url.absoluteString
            guard self.isCurrentLoad(loadGeneration, on: handle) else {
                Logger.shared.log("Player stopped or load superseded before loadfile submission: load dropped", type: "Info")
                return
            }
            self.pendingInitialSubtitlesGeneration = self.pendingExternalSubtitles.isEmpty ? nil : loadGeneration
            let status = self.issueLoadfile(handle, target: target, generation: loadGeneration)
            if status < 0 {
                // No reply and no start will come for it; the old file's
                // positions stay held back, as they belong to another item.
                self.pendingInitialSubtitlesGeneration = nil
                Logger.shared.log("loadfile was refused (\(status)), positions stay held back", type: "Error")
                self.notifyLoadFailure(generation: loadGeneration)
            }
        }
    }

    private func isCurrentLoad(_ generation: UInt, on handle: OpaquePointer) -> Bool {
        mpv == handle && !isStopping && requestedLoadGeneration == generation
    }

    /// Queues a loadfile for `target`. Async like the stop before it, so mpv
    /// runs the two in order; the reply, tagged with the generation, names the
    /// new playlist entry.
    private func issueLoadfile(_ handle: OpaquePointer, target: String, generation loadGeneration: UInt) -> Int32 {
        pendingLoads.append((loadGeneration, nil))
        let status = command(handle, ["loadfile", target, "replace"], replyUserdata: UInt64(loadGeneration))
        if status < 0 {
            pendingLoads.removeAll { $0.generation == loadGeneration }
        }
        return status
    }

    /// The `playlist_entry_id` field of a loadfile result.
    private static func playlistEntryId(in result: mpv_node) -> Int64? {
        guard result.format == MPV_FORMAT_NODE_MAP, let fields = result.u.list?.pointee else { return nil }
        for index in 0..<Int(fields.num) where fields.keys[index].map({ String(cString: $0) }) == "playlist_entry_id" {
            let value = fields.values[index]
            return value.format == MPV_FORMAT_INT64 ? value.u.int64 : nil
        }
        return nil
    }
    
    func applyPreset(_ preset: PlayerPreset) {
        guard let handle = mpv else { return }
        queue.async { [weak self] in
            guard let self else { return }
            self.apply(commands: preset.commands, on: handle)
        }
    }
    
    // MARK: - Property Helpers

    private var isOnQueue: Bool {
        DispatchQueue.getSpecific(key: Self.queueKey) == true
    }

    /// Runs `work` on the serial mpv work queue without ever blocking the
    /// caller. Blocking libmpv client calls (mpv_get_property /
    /// mpv_set_property / mpv_command) wait on the core's dispatch lock, and
    /// during vo_create the core rendezvouses with the vo thread, whose
    /// avfoundation preinit dispatch_syncs onto the MAIN queue. A blocking
    /// client call made from main in that window therefore deadlocks
    /// main ⇄ core ⇄ vo until the 10s scene-update watchdog kills the app
    /// (0x8BADF00D). Every public mpv-touching entry point hops through here;
    /// callers already on the queue (event handlers, the load block) run
    /// inline so their ordering is unchanged.
    private func onQueue(_ work: @escaping () -> Void) {
        if isOnQueue { work() } else { queue.async(execute: work) }
    }

    private func setOption(name: String, value: String) {
        guard let handle = mpv else { return }
        checkError(mpv_set_option_string(handle, name, value))
    }

    private func setProperty(name: String, value: String) {
        onQueue { [weak self] in
            guard let self, let handle = self.mpv else { return }
            let status = mpv_set_property_string(handle, name, value)
            if status < 0 {
                // The header list holds the Jellyfin token and the proxy auth
                // headers, and this log reaches the exportable app log, so it is
                // named without its value, as the Android module already does.
                let shown = name == "http-header-fields" ? name : "\(name)=\(value)"
                Logger.shared.log("Failed to set property \(shown) (\(status))", type: "Warn")
            }
        }
    }
    
    /// Mute the player itself; the device output volume is left untouched.
    ///
    /// The flag is retained so it survives mpv re-creation (next episode,
    /// bitrate change, track re-negotiation). Without it the new instance would
    /// come back audible while JS still believes playback is muted.
    func setMute(_ muted: Bool) {
        isMuted = muted
        setProperty(name: "mute", value: muted ? "yes" : "no")
    }

    private func clearProperty(name: String) {
        onQueue { [weak self] in
            guard let self, let handle = self.mpv else { return }
            let status = mpv_set_property(handle, name, MPV_FORMAT_NONE, nil)
            if status < 0 {
                Logger.shared.log("Failed to clear property \(name) (\(status))", type: "Warn")
            }
        }
    }
    
    private func updateHTTPHeaders(_ headers: [String: String]?, on handle: OpaquePointer) {
        commandSync(handle, ["no-osd", "change-list", "http-header-fields", "clr", ""])
        for (name, value) in headers ?? [:] {
            commandSync(handle, ["no-osd", "change-list", "http-header-fields", "append", "\(name): \(value)"])
        }
    }
    
    private func observeProperties() {
        guard let handle = mpv else { return }
        let properties: [(String, mpv_format)] = [
            ("duration", MPV_FORMAT_DOUBLE),
            ("time-pos", MPV_FORMAT_DOUBLE),
            ("pause", MPV_FORMAT_FLAG),
            ("track-list/count", MPV_FORMAT_INT64),
            ("sub-ass-extradata", MPV_FORMAT_STRING),
            ("sid", MPV_FORMAT_STRING),
            ("paused-for-cache", MPV_FORMAT_FLAG),
            ("demuxer-cache-duration", MPV_FORMAT_DOUBLE),
            ("deinterlace-active", MPV_FORMAT_FLAG)
        ]
        #if os(iOS)
        mpv_observe_property(handle, 0, "hwdec-current", MPV_FORMAT_STRING)
        #endif
        for (name, format) in properties {
            mpv_observe_property(handle, 0, name, format)
        }
    }
    
    private func apply(commands: [[String]], on handle: OpaquePointer) {
        for command in commands {
            guard !command.isEmpty else { continue }
            self.command(handle, command)
        }
    }
    
    @discardableResult
    private func command(_ handle: OpaquePointer, _ args: [String], replyUserdata: UInt64 = 0) -> Int32 {
        guard !args.isEmpty else { return -1 }
        return withCStringArray(args) { pointer in
            mpv_command_async(handle, replyUserdata, pointer)
        }
    }
    
    @discardableResult
    private func commandSync(_ handle: OpaquePointer, _ args: [String]) -> Int32 {
        guard !args.isEmpty else { return -1 }
        return withCStringArray(args) { pointer in
            mpv_command(handle, pointer)
        }
    }

    /// Teardown helper for stop(): sends "quit" and drains pending events.
    /// Static so the teardown block never captures self (stop() can run from
    /// deinit, where escaping self is unsafe).
    private static func quitAndDrain(_ handle: OpaquePointer) {
        "quit".withCString { quit in
            var args: [UnsafePointer<CChar>?] = [quit, nil]
            args.withUnsafeMutableBufferPointer { buffer in
                _ = mpv_command(handle, buffer.baseAddress)
            }
        }
        var drainCount = 0
        let maxDrain = 100
        while drainCount < maxDrain, let event = mpv_wait_event(handle, 0.1)?.pointee {
            if event.event_id == MPV_EVENT_NONE || event.event_id == MPV_EVENT_SHUTDOWN {
                break
            }
            drainCount += 1
        }
    }
    
    private func checkError(_ status: CInt) {
        if status < 0 {
            Logger.shared.log("MPV API error: \(String(cString: mpv_error_string(status)))", type: "Error")
        }
    }
    
    // MARK: - Event Handling
    
    private func processEvents() {
        queue.async { [weak self] in
            guard let self else { return }

            while self.mpv != nil && !self.isStopping {
                guard let handle = self.mpv,
                      let eventPointer = mpv_wait_event(handle, 0) else { return }
                let event = eventPointer.pointee
                if event.event_id == MPV_EVENT_NONE { break }
                self.handleEvent(event)
                if event.event_id == MPV_EVENT_SHUTDOWN { break }
            }
        }
    }
    
    private func notifyLoadFailure(generation: UInt) {
        playbackStart.loadFailed()
        DispatchQueue.main.async { [weak self] in
            guard let self, self.requestedLoadGeneration == generation else { return }
            self.delegate?.renderer(self, didChangeLoading: false, loadGeneration: generation)
            self.delegate?.renderer(self, didFailToLoad: MpvLoadFailure.message, loadGeneration: generation)
        }
    }

    /// A load that failed on a cached CA file goes once more if the server's CAs changed. A server that is down takes
    /// ten seconds to give up on, and this queue carries the pause, the stop and the next load: it is asked elsewhere.
    private func retryAfterTlsFailure(_ handle: OpaquePointer, url: URL, generation: UInt, error: CInt) {
        MpvTrustAnchors.shared.refreshIfChanged(for: url, previousAnchors: activeLoadCaAnchors, on: queue) { [weak self] refreshed in
            guard let self, self.isCurrentLoad(generation, on: handle), self.latestLoadGeneration == generation else { return }
            if let refreshedPath = refreshed?.path,
               MpvTlsOptions.apply(caFile: refreshedPath, verify: true, { mpv_set_property_string(handle, $0, $1) },
                                   warn: { Logger.shared.log($0, type: "Warn") }) {
                Logger.shared.log("Retrying stream load after refreshing CA file for mpv", type: "Info")
                guard self.isCurrentLoad(generation, on: handle) else { return }
                if self.issueLoadfile(handle, target: url.absoluteString, generation: generation) >= 0 { return }
            }
            self.reportDroppedFile(generation: generation, error: error)
        }
    }

    /// A file mpv could not open (401, 404, server gone) otherwise left the
    /// spinner up with no error.
    private func reportDroppedFile(generation: UInt, error: CInt) {
        Logger.shared.log(
            "mpv dropped the file it was loading: \(String(cString: mpv_error_string(error)))",
            type: "Error"
        )
        notifyLoadFailure(generation: generation)
    }

    /// Tells the delegate the loading an event changed, as `playbackStart`
    /// answered it; nil when it did not change. Named by its load: the end of
    /// the replaced file's stall can land after load() was asked for, and
    /// nothing would raise the loading again during the new open.
    private func reportLoading(_ loading: Bool?) {
        guard let loading else { return }
        let generation = activeLoadGeneration
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.delegate?.renderer(self, didChangeLoading: loading, loadGeneration: generation)
        }
    }

    /// The load's playback started: its clock starts where mpv's did, reported
    /// now rather than at the next throttled time-pos, so the loading ends on
    /// it. Without a readable time-pos the position it was told to start at
    /// stands.
    private func reportPlaybackStart(generation: UInt) {
        guard let handle = mpv else { return }
        var position = cachedPosition
        var value = Double(0)
        if getProperty(handle: handle, name: "time-pos", format: MPV_FORMAT_DOUBLE, value: &value) >= 0,
           value.isFinite, value >= 0 {
            position = value
            cachedPosition = value
        }
        lastProgressUpdateTime = CFAbsoluteTimeGetCurrent()
        let duration = cachedDuration
        let cacheSeconds = cachedCacheSeconds
        Logger.shared.log("Playback started at \(String(format: "%.1f", position)) s", type: "Info")
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.delegate?.renderer(self, didUpdatePosition: position, duration: duration, cacheSeconds: cacheSeconds, loadGeneration: generation)
        }
    }

    private func handleEvent(_ event: mpv_event) {
        switch event.event_id {
        case MPV_EVENT_COMMAND_REPLY:
            // Only loadfile is sent with a reply tag: its load generation.
            guard event.reply_userdata != 0,
                  let index = pendingLoads.firstIndex(where: { UInt64($0.generation) == event.reply_userdata })
            else { break }
            if event.error < 0 {
                // mpv refused the file: nothing will start for this load.
                let generation = pendingLoads[index].generation
                pendingLoads.remove(at: index)
                if pendingLoads.isEmpty && generation == latestLoadGeneration && !isStopping {
                    Logger.shared.log("mpv rejected loadfile (\(event.error))", type: "Error")
                    notifyLoadFailure(generation: generation)
                }
            } else if let reply = event.data?.assumingMemoryBound(to: mpv_event_command.self).pointee {
                pendingLoads[index].entryId = Self.playlistEntryId(in: reply.result)
            }

        case MPV_EVENT_AUDIO_RECONFIG:
            notifyAudioOutputOpened()
        case MPV_EVENT_VIDEO_RECONFIG:
            applySubtitleLayout()
            logDeinterlaceActive(atReconfig: true)
            // On tvOS, mpv can first expose color properties here.
            // See https://github.com/streamyfin/streamyfin/issues/1902
            detectHDRMode(requireActiveVideo: true)
        case MPV_EVENT_START_FILE:
            #if os(iOS)
            videoToolboxRecovery = VideoToolboxRecovery()
            #endif
            deinterlaceLog.fileStarted()
            displayCriteriaDetector.reset()
            let entryId = event.data?.assumingMemoryBound(to: mpv_event_start_file.self).pointee.playlist_entry_id
            // A load whose reply named no entry falls back to order, so it
            // still becomes current instead of holding every position back.
            if let index = pendingLoads.firstIndex(where: { $0.entryId == entryId })
                ?? pendingLoads.firstIndex(where: { $0.entryId == nil }) {
                activeLoadGeneration = pendingLoads[index].generation
                // The loads queued before it were replaced before mpv got to their file.
                pendingLoads.removeFirst(index + 1)
            } else if isLoadPending {
                Logger.shared.log("A file started that no pending load names", type: "Warn")
            }
            if !isLoadPending && skippedReplacedFileUpdates > 0 {
                Logger.shared.log(
                    "Skipped \(skippedReplacedFileUpdates) position update(s) from the file being replaced",
                    type: "Info"
                )
                skippedReplacedFileUpdates = 0
            }

        case MPV_EVENT_FILE_LOADED:
            guard !isLoadPending, requestedLoadGeneration == activeLoadGeneration, let handle = mpv else { break }
            applySubtitleLayout()
            // Setting sid/aid before loadfile does not reliably stick for embedded tracks.
            if let audioId = initialAudioId, audioId > 0 {
                setAudioTrack(audioId)
            }
            if subtitleSelectionGeneration == initialSubtitleSelectionGeneration {
                if let subId = pendingInitialSubtitleId {
                    applySubtitleTrack(subId)
                    if getStringProperty(handle: handle, name: "sid") != "no" {
                        pendingInitialSubtitleId = nil
                    }
                } else {
                    applyDisableSubtitles()
                }
            }
            let subtitleURLs = pendingExternalSubtitles
            pendingExternalSubtitles.removeAll()
            let generation = activeLoadGeneration
            addSubtitleFiles(subtitleURLs[...], flag: "auto", selectionGeneration: nil, on: handle) { [weak self] in
                guard let self else { return }
                // An initial external track may have been unavailable until its file arrived.
                if let subId = self.pendingInitialSubtitleId {
                    self.applySubtitleTrack(subId)
                    self.pendingInitialSubtitleId = nil
                }
                if self.pendingInitialSubtitlesGeneration == generation {
                    self.pendingInitialSubtitlesGeneration = nil
                }
                // JS reapplies its identity selection after the disable and after sidecars arrive.
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.requestedLoadGeneration == generation else { return }
                    self.delegate?.renderer(self, didBecomeTracksReady: true, loadGeneration: generation)
                }
            }
            if !isReadyToSeek {
                isReadyToSeek = true
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.delegate?.renderer(self, didBecomeReadyToSeek: true, loadGeneration: generation)
                }
            }
            // The loading goes on until the load's first playback restart: the
            // first frame can wait seconds more for the server.

            // Detect HDR mode for tvOS display switching
            detectHDRMode()

        case MPV_EVENT_SEEK:
            // Seek started - show loading indicator and enable immediate progress updates
            isSeeking = true
            reportLoading(playbackStart.seekStarted())

        case MPV_EVENT_PLAYBACK_RESTART:
            // Video playback has started/restarted (including after seek)
            isSeeking = false
            #if os(iOS)
            // The decoder in use may not be known yet at the first reconfigure.
            // Successive files can report the same hwdec-current without a
            // property change. Sample the active decoder for each new file.
            if let handle = mpv {
                refreshVideoToolboxRecovery(handle)
            }
            // A file that opened while nothing could show it kept its track
            // through the open (UnseenVideo): off now if still unseen.
            if !isLoadPending, unseenVideo.playbackRestarted() {
                DispatchQueue.main.async { [weak self] in self?.layerMayBeHidden() }
            }
            #endif
            // The landed time-pos can be observed after this event, and a pause
            // that came while the seek was pending stored the pre-seek position.
            // Record the landed position here so the picture in picture range
            // rebuild queued below reads it.
            if !isLoadPending, let handle = mpv {
                var landed = Double(0)
                if getProperty(handle: handle, name: "time-pos", format: MPV_FORMAT_DOUBLE, value: &landed) >= 0,
                   landed.isFinite, landed >= 0 {
                    cachedPosition = landed
                }
            }
            let generation = activeLoadGeneration
            let restart = playbackStart.playbackRestarted(loadPending: isLoadPending)
            if restart.startsPlayback {
                reportPlaybackStart(generation: generation)
            }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.delegate?.rendererPlaybackDidRestart(
                    self,
                    loadGeneration: generation
                )
            }
            // A seek ending in the file being replaced leaves the new load
            // opening.
            reportLoading(restart.loading)
        case MPV_EVENT_END_FILE:
            guard let endFile = event.data?.assumingMemoryBound(to: mpv_event_end_file.self).pointee else { break }
            // Only a real EOF counts as "playback ended". Stop, quit and
            // redirect fire during teardown and stream replacement, where an
            // end event would incorrectly trigger the native player's
            // auto-advance/auto-close.
            if endFile.reason == MPV_END_FILE_REASON_EOF {
                let generation = activeLoadGeneration
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.delegate?.rendererDidReachEnd(self, loadGeneration: generation)
                }
            } else if MpvLoadFailure.isFailure(
                endedWithError: endFile.reason == MPV_END_FILE_REASON_ERROR,
                activeGeneration: activeLoadGeneration,
                latestGeneration: latestLoadGeneration
            ) {
                guard requestedLoadGeneration == activeLoadGeneration else { break }
                if let handle = mpv, let currentURL = activeVideoURL,
                   MpvTlsOptions.shouldRetryAfterTlsFailure(
                       url: currentURL,
                       usedCachedCaFile: activeLoadUsedCachedCaFile,
                       alreadyRetried: activeLoadTlsRetryAttempted,
                       fileOpened: isReadyToSeek
                   ) {
                    activeLoadTlsRetryAttempted = true
                    retryAfterTlsFailure(handle, url: currentURL, generation: activeLoadGeneration, error: endFile.error)
                    break
                }
                #if os(iOS)
                if endFile.error == MPV_ERROR_NOTHING_TO_PLAY.rawValue,
                   let handle = mpv, let currentURL = activeVideoURL, unseenVideo.nothingToPlay() {
                    Logger.shared.log("No sound in this file: opening it again with its video", type: "Info")
                    setProperty(name: "vid", value: "auto")
                    let target = currentURL.isFileURL ? currentURL.path : currentURL.absoluteString
                    if issueLoadfile(handle, target: target, generation: activeLoadGeneration) >= 0 { break }
                }
                #endif
                reportDroppedFile(generation: activeLoadGeneration, error: endFile.error)
            }

        case MPV_EVENT_PROPERTY_CHANGE:
            if let property = event.data?.assumingMemoryBound(to: mpv_event_property.self).pointee.name {
                let name = String(cString: property)
                refreshProperty(named: name, event: event)
            }

        case MPV_EVENT_SHUTDOWN:
            Logger.shared.log("mpv shutdown", type: "Warn")

        case MPV_EVENT_LOG_MESSAGE:
            if let logMessagePointer = event.data?.assumingMemoryBound(to: mpv_event_log_message.self) {
                let component = String(cString: logMessagePointer.pointee.prefix)
                // A stream mpv cannot open is written whole, the session's token in its query: masked before any log.
                let text = LogRedaction.redactCredentials(
                    String(cString: logMessagePointer.pointee.text).trimmingCharacters(in: .whitespacesAndNewlines)
                )
                // Route on mpv's own level, not on the message text: CoreAudio
                // failures read "unable to ... (what/-10879)" and contain
                // neither "error" nor "warn", so the old substring match
                // dropped exactly the lines that mattered.
                let level = logMessagePointer.pointee.log_level.rawValue
                if level <= MPV_LOG_LEVEL_ERROR.rawValue {
                    Logger.shared.log("mpv[\(component)] \(text)", type: "Error")
                } else if level <= MPV_LOG_LEVEL_WARN.rawValue {
                    Logger.shared.log("mpv[\(component)] \(text)", type: "Warn")
                } else if Self.isDiagnosticInfoLine(component: component, text: text) {
                    // Info is requested for the audio/video output summaries
                    // only; the rest (track listings, "Playing:", ...) would
                    // crowd the app log's small ring buffer.
                    Logger.shared.log("mpv[\(component)] \(text)", type: "Info")
                }
            }
        default:
            break
        }
    }
    
    /// mpv sends the event each time it opens its audio output. Observing
    /// "current-ao" misses some: a file that swaps in at another sample rate
    /// reopens the same output, and the property's value has not changed.
    private func notifyAudioOutputOpened() {
        // It is sent for a closed output too, which has no name.
        guard let handle = mpv,
              let aoName = getStringProperty(handle: handle, name: "current-ao") else { return }
        print("[MPV] 🔊 Audio output selected: \(aoName)")
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.delegate?.renderer(self, didSelectAudioOutput: aoName)
        }
    }

    private func refreshProperty(named name: String, event: mpv_event) {
        guard let handle = mpv else { return }
        switch name {
        #if os(iOS)
        case "hwdec-current":
            refreshVideoToolboxRecovery(handle)
        #endif
        case "duration":
            guard !isLoadPending else {
                skippedReplacedFileUpdates += 1
                break
            }
            var value = Double(0)
            let status = getProperty(handle: handle, name: name, format: MPV_FORMAT_DOUBLE, value: &value)
            if status >= 0 {
                cachedDuration = value
                // A live stream's duration is how far mpv has read, and it moves
                // many times a second: posting each one sent JS a full tick for
                // nothing. Its position still ticks with time-pos.
                guard !currentIsLive else { break }
                let generation = activeLoadGeneration
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.delegate?.renderer(self, didUpdatePosition: self.cachedPosition, duration: self.cachedDuration, cacheSeconds: self.cachedCacheSeconds, loadGeneration: generation)
                }
            }
        case "time-pos":
            guard !isLoadPending else {
                skippedReplacedFileUpdates += 1
                break
            }
            var value = Double(0)
            let status = getProperty(handle: handle, name: name, format: MPV_FORMAT_DOUBLE, value: &value)
            // Until the load plays, time-pos is 0 (before the start seek) or
            // that seek's target, not where playback is.
            if status >= 0, let position = playbackStart.timePosChanged(value) {
                cachedPosition = position
                // Always update immediately when seeking, otherwise throttle to once per second
                let now = CFAbsoluteTimeGetCurrent()
                let shouldUpdate = isSeeking || (now - lastProgressUpdateTime >= 1.0)
                if shouldUpdate {
                    lastProgressUpdateTime = now
                    let generation = activeLoadGeneration
                    DispatchQueue.main.async { [weak self] in
                        guard let self else { return }
                        self.delegate?.renderer(self, didUpdatePosition: self.cachedPosition, duration: self.cachedDuration, cacheSeconds: self.cachedCacheSeconds, loadGeneration: generation)
                    }
                }
            }
        case "demuxer-cache-duration":
            guard !isLoadPending else { break }
            var value = Double(0)
            let status = getProperty(handle: handle, name: name, format: MPV_FORMAT_DOUBLE, value: &value)
            if status >= 0 {
                cachedCacheSeconds = value
            }
        case "pause":
            var flag: Int32 = 0
            let status = getProperty(handle: handle, name: name, format: MPV_FORMAT_FLAG, value: &flag)
            if status >= 0 {
                let newPaused = flag != 0
                #if os(iOS)
                // A wake can sample a pause that mpv coalesces with resume.
                // Recovery needs the current value even when the cache agrees.
                let pausedAt = ProcessInfo.processInfo.systemUptime
                videoToolboxRecovery.playbackPauseChanged(newPaused, at: pausedAt)
                var budget = decoderResetBudget
                budget.playbackPauseChanged(newPaused, at: pausedAt)
                decoderResetBudget = budget
                if !newPaused {
                    refreshVideoToolboxRecovery(handle)
                }
                #endif
                if newPaused != isPaused {
                    isPaused = newPaused
                    // The playing clock is reported only once per second and
                    // cachedPosition can contain an optimistic seek target.
                    // Capture mpv's physical clock before the immediate pause
                    // report, keeping both callbacks immutable and ordered.
                    // None before the load plays: it has no clock yet.
                    var physicalPosition = Double(0)
                    let positionStatus = newPaused && playbackStart.hasStarted
                        ? getProperty(handle: handle, name: "time-pos", format: MPV_FORMAT_DOUBLE, value: &physicalPosition)
                        : -1
                    let pausedPosition: Double? = positionStatus >= 0
                        && physicalPosition.isFinite && physicalPosition >= 0
                        ? physicalPosition : nil
                    // A seek mpv never applied leaves its target in the cache, and no
                    // time-pos replaces it while paused; the picture in picture window
                    // reads the cache when the pause is sent.
                    if let pausedPosition { cachedPosition = pausedPosition }
                    let duration = cachedDuration
                    let cacheSeconds = cachedCacheSeconds
                    let generation = activeLoadGeneration
                    DispatchQueue.main.async { [weak self] in
                        guard let self else { return }
                        if let pausedPosition {
                            self.delegate?.renderer(self, didUpdatePosition: pausedPosition, duration: duration, cacheSeconds: cacheSeconds, loadGeneration: generation)
                        }
                        self.delegate?.renderer(self, didChangePause: newPaused)
                    }
                }
            }
        case "paused-for-cache":
            // A stall of a load that plays; before that the load reads as
            // loading already.
            var flag: Int32 = 0
            let status = getProperty(handle: handle, name: name, format: MPV_FORMAT_FLAG, value: &flag)
            if status >= 0 {
                reportLoading(playbackStart.pausedForCacheChanged(flag != 0))
            }
        case "sub-ass-extradata", "sid":
            applySubtitleLayout()
        case "track-list/count":
            guard pendingInitialSubtitlesGeneration != activeLoadGeneration else { break }
            let generation = activeLoadGeneration
            var trackCount: Int64 = 0
            let status = getProperty(handle: handle, name: name, format: MPV_FORMAT_INT64, value: &trackCount)
            if status >= 0 && trackCount > 0 {
                Logger.shared.log("Track list updated: \(trackCount) tracks available", type: "Info")
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.requestedLoadGeneration == generation else { return }
                    self.delegate?.renderer(self, didBecomeTracksReady: true, loadGeneration: generation)
                }
            }
        case "deinterlace-active":
            logDeinterlaceActive(atReconfig: false)
        default:
            break
        }
    }
    
    // MARK: - Audio diagnostics

    /// mpv "info" lines worth keeping in the app log: the negotiated output
    /// summaries ("AO: [audiounit] 48000Hz stereo 2ch floatp", "VO: ...") and
    /// anything the audio output itself says. Everything else at info level
    /// is per-track chatter.
    private static func isDiagnosticInfoLine(component: String, text: String) -> Bool {
        if component == "ao" || component.hasPrefix("ao/") { return true }
        return text.hasPrefix("AO: ") || text.hasPrefix("VO: ")
    }

    /// One line describing the AVAudioSession output route, written to the app
    /// log so it shows up in an export - or on the TV's log screen, which has
    /// no export. Silent tvOS audio (#1673) was guessed at twice because nothing
    /// recorded what the HDMI route actually reported; this is that record.
    /// Channel labels are CoreAudio AudioChannelLabel values (1=L, 2=R, 3=C,
    /// 4=LFE, 5=Ls, 6=Rs, ...; 0xFFFFFFFF=unknown; 0x1000N=discrete N).
    ///
    /// Read off the main thread: each of these getters can be a synchronous
    /// round trip to the audio server, and the route change notification
    /// arrives on main. One of them held it for 3 seconds there (Sentry
    /// REACT-NATIVE-3G). A queue of its own, so a slow read never delays the
    /// session changes playback waits for.
    private func logAudioRoute(_ reason: String) {
        Self.audioRouteLogQueue.async {
            let session = AVAudioSession.sharedInstance()
            let outputs = session.currentRoute.outputs.map { port -> String in
                let channels = port.channels ?? []
                let labels = channels.map { String($0.channelLabel) }.joined(separator: ",")
                return "\(port.portType.rawValue)(\(channels.count)ch labels=[\(labels)])"
            }
            Logger.shared.log(
                "Audio route (\(reason)): outputs=\(outputs.joined(separator: " + ")) "
                    + "outputChannels=\(session.outputNumberOfChannels) "
                    + "maxChannels=\(session.maximumOutputNumberOfChannels) "
                    + "sampleRate=\(Int(session.sampleRate)) "
                    + "outputLatency=\(Int(session.outputLatency * 1000))ms",
                type: "Info"
            )
        }
    }

    /// Serial, so the route lines keep the order they were requested in.
    private static let audioRouteLogQueue = DispatchQueue(label: "mpv.audio-route-log", qos: .utility)

    private func getStringProperty(handle: OpaquePointer, name: String) -> String? {
        var result: String?
        if let cString = mpv_get_property_string(handle, name) {
            result = String(cString: cString)
            mpv_free(cString)
        }
        return result
    }
    
    @discardableResult
    private func getProperty<T>(handle: OpaquePointer, name: String, format: mpv_format, value: inout T) -> Int32 {
        return withUnsafeMutablePointer(to: &value) { mutablePointer in
            return mpv_get_property(handle, name, format, mutablePointer)
        }
    }
    
    @inline(__always)
    private func withCStringArray<R>(_ args: [String], body: (UnsafeMutablePointer<UnsafePointer<CChar>?>?) -> R) -> R {
        var cStrings = [UnsafeMutablePointer<CChar>?]()
        cStrings.reserveCapacity(args.count + 1)
        for s in args {
            cStrings.append(strdup(s))
        }
        cStrings.append(nil)
        defer {
            for ptr in cStrings where ptr != nil {
                free(ptr)
            }
        }
        
        return cStrings.withUnsafeMutableBufferPointer { buffer in
            return buffer.baseAddress!.withMemoryRebound(to: UnsafePointer<CChar>?.self, capacity: buffer.count) { rebound in
                return body(UnsafeMutablePointer(mutating: rebound))
            }
        }
    }
    
    // MARK: - Playback Controls
    
    func play() {
        // Same order as when the session was activated inline on the main
        // thread: active first, then unpause, or the audio unit fails to start
        // against an inactive session.
        onQueue {
            PlayerAudioSession.shared.waitForPendingChanges()
        }
        setProperty(name: "pause", value: "no")
    }
    
    func pausePlayback() {
        setProperty(name: "pause", value: "yes")
    }
    
    func togglePause() {
        if isPaused { play() } else { pausePlayback() }
    }
    
    func seek(to seconds: Double, exact: Bool = false) {
        guard mpv != nil else { return }
        let clamped = max(0, seconds)
        cachedPosition = clamped
        onQueue { [weak self] in
            guard let self, let handle = self.mpv else { return }
            self.commandSync(handle, ["seek", String(clamped), exact ? "absolute+exact" : "absolute"])
        }
    }



    func seek(by seconds: Double) {
        guard mpv != nil else { return }
        let newPosition = max(0, cachedPosition + seconds)
        cachedPosition = newPosition
        onQueue { [weak self] in
            guard let self, let handle = self.mpv else { return }
            self.commandSync(handle, ["seek", String(seconds), "relative"])
        }
    }

    /// Capture the actual clipping viewport, which can be smaller than the
    /// expanded video layer. MPVKit restores the overlay's frame on redraw, so
    /// leave that frame alone and map subtitle layout into its visible portion.
    func syncSubtitleLayerFrame() {
        #if os(iOS)
        layoutLastFrameCover()
        #endif
        let canvas = displayLayer.bounds.size
        let viewport = displayLayer.superlayer?.bounds.size ?? canvas
        let fill = displayLayer.videoGravity == .resizeAspectFill
        onQueue { [weak self] in
            guard let self else { return }
            self.subtitleCanvas = canvas
            self.subtitleViewport = viewport
            self.subtitleFill = fill
            self.applySubtitleLayout()
        }
    }

    /// Logs whether mpv's `deinterlace=auto` is acting on the video, once per
    /// change (see `DeinterlaceLog`). Event handlers only, on `queue`.
    private func logDeinterlaceActive(atReconfig: Bool) {
        guard let handle = mpv else { return }
        var flag: Int32 = 0
        // Unavailable between files, when mpv has no video chain.
        guard getProperty(handle: handle, name: "deinterlace-active", format: MPV_FORMAT_FLAG, value: &flag) >= 0 else { return }
        let active = flag != 0
        let line = atReconfig
            ? deinterlaceLog.lineAtReconfig(active: active)
            : deinterlaceLog.lineAtPropertyChange(active: active)
        if let line {
            Logger.shared.log(line, type: "Info")
        }
    }

    private func applySubtitleLayout() {
        guard let handle = mpv else { return }
        var canvas = subtitleCanvas
        var reference = subtitleViewport
        if Self.compositesSubtitles {
            // A composited OSD follows the video's fit/fill transform. An
            // overlay is already rendered at display-layer size by MPVKit.
            var width: Int64 = 0
            var height: Int64 = 0
            _ = getProperty(handle: handle, name: "video-out-params/w", format: MPV_FORMAT_INT64, value: &width)
            _ = getProperty(handle: handle, name: "video-out-params/h", format: MPV_FORMAT_INT64, value: &height)
            guard width > 0, height > 0 else { return }
            let w = CGFloat(width), h = CGFloat(height)
            let fit = min(subtitleCanvas.width / w, subtitleCanvas.height / h)
            let fill = max(subtitleCanvas.width / w, subtitleCanvas.height / h)
            reference = CGSize(width: w * fit, height: h * fit)
            let zoom = subtitleFill ? fill : fit
            canvas = CGSize(width: w * zoom, height: h * zoom)
        }
        var sid: Int64 = -1
        _ = getProperty(handle: handle, name: "sid", format: MPV_FORMAT_INT64, value: &sid)
        let codec = sid >= 0 ? subtitleCodec(handle: handle, trackId: sid) : nil
        let layout = subtitleStyle.drawn(codec: codec).fitting(canvas: canvas, viewport: subtitleViewport, reference: reference)
        setProperty(name: "sub-scale", value: String(layout.scale))
        setProperty(name: "sub-pos", value: String(layout.position))
        setProperty(name: "sub-margin-x", value: String(Int(layout.marginX.rounded())))
        setProperty(name: "sub-margin-y", value: String(Int(layout.marginY.rounded())))
        // ASS ignores sub-margin-x/y. Override only its authored style margins,
        // in the script's own PlayRes coordinates; keep font/color/tag styling.
        let metadata = getStringProperty(handle: handle, name: "sub-ass-extradata")
        if metadata != subtitleASSMetadata {
            subtitleASSMetadata = metadata
            subtitleASSLayout = metadata.flatMap { ASSSubtitleLayout(extradata: $0) }
        }
        let marginOverrides = subtitleASSLayout?.overrides(
            canvas: canvas, viewport: subtitleViewport, reference: reference,
            position: subtitleStyle.position
        ) ?? []
        let isASS = codec == "ass" || codec == "ssa"
        let overrides = (isASS ? ["Encoding=-1"] : []) + marginOverrides
        guard overrides != subtitleASSOverrides else { return }
        // Updating this option reloads the subtitle decoder. Deduplicate so
        // layout callbacks and the resulting metadata event cannot reload it
        // repeatedly. A node array preserves commas in ASS style names.
        let strings = overrides.map { strdup($0)! }
        defer { strings.forEach { free($0) } }
        var nodes = strings.map { string -> mpv_node in
            var node = mpv_node()
            node.format = MPV_FORMAT_STRING
            node.u.string = string
            return node
        }
        let status = nodes.withUnsafeMutableBufferPointer { buffer -> Int32 in
            var list = mpv_node_list(num: Int32(buffer.count), values: buffer.baseAddress, keys: nil)
            return withUnsafeMutablePointer(to: &list) { listPointer in
                var node = mpv_node()
                node.format = MPV_FORMAT_NODE_ARRAY
                node.u.list = listPointer
                return mpv_set_property(handle, "sub-ass-style-overrides", MPV_FORMAT_NODE, &node)
            }
        }
        if status >= 0 { subtitleASSOverrides = overrides }
    }
    
    /// mpv's latest time-pos, readable from any thread.
    var currentPosition: Double { cachedPosition }

    /// Sync timebase - no-op for vo_avfoundation (mpv handles timing)
    func syncTimebase() {
        // vo_avfoundation manages its own timebase
    }
    
    func setSpeed(_ speed: Double) {
        playbackSpeed = speed
        setProperty(name: "speed", value: String(speed))
    }
    
    func getSpeed() -> Double {
        // Cached mirror, not a live mpv read: speed only changes through
        // setSpeed(), and a blocking mpv_get_property here may run on the
        // main thread (see onQueue).
        return playbackSpeed
    }
    
    // MARK: - Subtitle Controls

    /// Non-blocking track enumeration; the completion fires on the mpv work
    /// queue. The blocking property reads must never run on the caller's
    /// thread (see onQueue).
    func getSubtitleTracks(completion: @escaping ([[String: Any]]) -> Void) {
        onQueue { [weak self] in
            completion(self?.getSubtitleTracksOnQueue() ?? [])
        }
    }

    private func getSubtitleTracksOnQueue() -> [[String: Any]] {
        guard let handle = mpv else {
            Logger.shared.log("getSubtitleTracks: mpv handle is nil", type: "Warn")
            return []
        }
        var tracks: [[String: Any]] = []
        
        var trackCount: Int64 = 0
        getProperty(handle: handle, name: "track-list/count", format: MPV_FORMAT_INT64, value: &trackCount)
        
        for i in 0..<trackCount {
            guard let trackType = getStringProperty(handle: handle, name: "track-list/\(i)/type"),
                  trackType == "sub" else { continue }
            
            var trackId: Int64 = 0
            guard getProperty(handle: handle, name: "track-list/\(i)/id", format: MPV_FORMAT_INT64, value: &trackId) >= 0 else { continue }

            var track: [String: Any] = ["id": Int(trackId)]
            
            if let title = getStringProperty(handle: handle, name: "track-list/\(i)/title") {
                track["title"] = title
            }
            
            if let lang = getStringProperty(handle: handle, name: "track-list/\(i)/lang") {
                track["lang"] = lang
            }

            if let codec = getStringProperty(handle: handle, name: "track-list/\(i)/codec") {
                track["codec"] = codec
            }

            // Identity fields used to map a Jellyfin subtitle to the real track
            // (instead of fragile positional counting). `external` + `external-filename`
            // uniquely identify a sub-added sidecar. `ff-index` is exposed for
            // diagnostics / potential future exact-index matching; the current
            // resolver matches embedded tracks by language/title, not ff-index.
            var external: Int32 = 0
            getProperty(handle: handle, name: "track-list/\(i)/external", format: MPV_FORMAT_FLAG, value: &external)
            track["external"] = external != 0

            if let extFilename = getStringProperty(handle: handle, name: "track-list/\(i)/external-filename") {
                track["externalFilename"] = subtitleLocalToOriginalURL[extFilename] ?? extFilename
            }

            var ffIndex: Int64 = 0
            if getProperty(handle: handle, name: "track-list/\(i)/ff-index", format: MPV_FORMAT_INT64, value: &ffIndex) >= 0 {
                track["ffIndex"] = Int(ffIndex)
            }

            var selected: Int32 = 0
            getProperty(handle: handle, name: "track-list/\(i)/selected", format: MPV_FORMAT_FLAG, value: &selected)
            track["selected"] = selected != 0

            Logger.shared.log("getSubtitleTracks: found sub track id=\(trackId), title=\(track["title"] ?? "none"), lang=\(track["lang"] ?? "none"), external=\(external != 0)", type: "Info")
            tracks.append(track)
        }
        
        Logger.shared.log("getSubtitleTracks: returning \(tracks.count) subtitle tracks", type: "Info")
        return tracks
    }
    
    func setSubtitleTrack(_ trackId: Int) {
        onQueue { [weak self] in
            guard let self else { return }
            self.pendingInitialSubtitleId = nil
            self.subtitleSelectionGeneration &+= 1
            self.applySubtitleTrack(trackId)
        }
    }

    private func applySubtitleTrack(_ trackId: Int) {
        Logger.shared.log("setSubtitleTrack: setting sid to \(trackId)", type: "Info")
        guard mpv != nil else {
            Logger.shared.log("setSubtitleTrack: mpv handle is nil!", type: "Error")
            return
        }
        
        if trackId < 0 {
            setProperty(name: "sid", value: "no")
        } else {
            setProperty(name: "sid", value: String(trackId))
        }
        refreshSubtitleLayout()
    }

    private func refreshSubtitleLayout() {
        onQueue { [weak self] in self?.applySubtitleLayout() }
    }

    private func subtitleCodec(handle: OpaquePointer, trackId: Int64) -> String? {
        var trackCount: Int64 = 0
        getProperty(handle: handle, name: "track-list/count", format: MPV_FORMAT_INT64, value: &trackCount)
        for i in 0..<trackCount {
            guard getStringProperty(handle: handle, name: "track-list/\(i)/type") == "sub" else { continue }
            var id: Int64 = 0
            guard getProperty(handle: handle, name: "track-list/\(i)/id", format: MPV_FORMAT_INT64, value: &id) >= 0,
                  id == trackId else { continue }
            return getStringProperty(handle: handle, name: "track-list/\(i)/codec")
        }
        return nil
    }

    func disableSubtitles() {
        onQueue { [weak self] in
            guard let self else { return }
            self.pendingInitialSubtitleId = nil
            self.subtitleSelectionGeneration &+= 1
            self.applyDisableSubtitles()
        }
    }

    private func applyDisableSubtitles() {
        setProperty(name: "sid", value: "no")
        refreshSubtitleLayout()
    }
    
    func getCurrentSubtitleTrack(completion: @escaping (Int) -> Void) {
        onQueue { [weak self] in
            guard let self, let handle = self.mpv else { return completion(0) }
            var sid: Int64 = 0
            self.getProperty(handle: handle, name: "sid", format: MPV_FORMAT_INT64, value: &sid)
            completion(Int(sid))
        }
    }
    
    func addSubtitleFile(url: String, select: Bool = true) {
        let flag = select ? "select" : "cached"
        onQueue { [weak self] in
            guard let self, let handle = self.mpv else { return }
            if select {
                self.pendingInitialSubtitleId = nil
                self.subtitleSelectionGeneration &+= 1
            }
            let expectedSelectionGeneration = self.subtitleSelectionGeneration
            self.addSubtitleFiles([url][...], flag: flag, selectionGeneration: expectedSelectionGeneration, on: handle) { [weak self] in
                if select, self?.subtitleSelectionGeneration == expectedSelectionGeneration {
                    self?.applySubtitleLayout()
                }
            }
        }
    }

    private func resetSubtitleDownloads() {
        subtitleSession?.invalidateAndCancel()
        subtitleSession = nil
        subtitleLocalToOriginalURL.removeAll()
        try? FileManager.default.removeItem(at: subtitleDirectory)
    }

    private func subtitleDownloadSession() -> URLSession {
        if let subtitleSession { return subtitleSession }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 30
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        // Download completions must move the temporary file before returning.
        // Running them on the renderer queue serializes that move with cleanup.
        let delegateQueue = OperationQueue()
        delegateQueue.maxConcurrentOperationCount = 1
        delegateQueue.underlyingQueue = queue
        let delegate = SubtitleRedirectDelegate(videoURL: activeVideoURL, headerNames: Array((activeVideoHeaders ?? [:]).keys))
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: delegateQueue)
        subtitleSession = session
        return session
    }

    private func addDownloadedSubtitle(at localPath: String, flag: String, on handle: OpaquePointer) {
        let status = commandSync(handle, ["sub-add", localPath, flag])
        if status < 0 {
            subtitleLocalToOriginalURL.removeValue(forKey: localPath)
            let downloadDir = URL(fileURLWithPath: localPath).deletingLastPathComponent()
            try? FileManager.default.removeItem(at: downloadDir)
            Logger.shared.log("mpv rejected downloaded external subtitle (\(status))", type: "Warn")
        }
    }

    private func addSubtitleFiles(
        _ urls: ArraySlice<String>, flag: String, selectionGeneration: UInt?,
        on handle: OpaquePointer, completion: @escaping () -> Void
    ) {
        let generation = latestLoadGeneration
        guard !isStopping, requestedLoadGeneration == generation else { return }
        let currentFlag = MpvTlsOptions.subtitleAddFlag(flag, expectedGeneration: selectionGeneration,
                                                       currentGeneration: subtitleSelectionGeneration)
        var remaining = urls
        while let originalURL = remaining.popFirst() {
            let parsedURL = URL(string: originalURL)
            if parsedURL?.isFileURL == true || (parsedURL?.scheme == nil && !originalURL.contains("://")) {
                commandSync(handle, ["sub-add", originalURL, currentFlag])
                continue
            }
            guard let subURL = parsedURL, let scheme = subURL.scheme?.lowercased(),
                  scheme == "http" || scheme == "https" else { continue }
            if let localPath = subtitleLocalToOriginalURL.first(where: { $0.value == originalURL })?.key {
                // Already added: a superseded "select" must not add it again.
                if flag == "select", let expected = selectionGeneration, subtitleSelectionGeneration != expected {
                    continue
                }
                addDownloadedSubtitle(at: localPath, flag: currentFlag, on: handle)
                continue
            }

            var request = URLRequest(url: subURL)
            if let videoURL = activeVideoURL, MpvTlsOptions.sameOrigin(subURL, videoURL), let headers = activeVideoHeaders {
                for (name, value) in headers {
                    request.setValue(value, forHTTPHeaderField: name)
                }
            }
            // Finish each subtitle before adding the next so mpv assigns track IDs in order.
            let next = remaining
            let session = subtitleDownloadSession()
            session.downloadTask(with: request) { [weak self, weak session] location, response, _ in
                guard let self, let session, self.subtitleSession === session, let handle = self.mpv, !self.isStopping,
                      self.requestedLoadGeneration == generation, self.latestLoadGeneration == generation else { return }
                defer {
                    self.addSubtitleFiles(next, flag: flag, selectionGeneration: selectionGeneration,
                                          on: handle, completion: completion)
                }
                guard let location, let response = response as? HTTPURLResponse,
                      (200..<300).contains(response.statusCode) else {
                    Logger.shared.log("Could not download an external subtitle", type: "Warn")
                    return
                }
                let currentFlag = MpvTlsOptions.subtitleAddFlag(flag, expectedGeneration: selectionGeneration,
                                                               currentGeneration: self.subtitleSelectionGeneration)
                if let localPath = self.subtitleLocalToOriginalURL.first(where: { $0.value == originalURL })?.key {
                    if flag == "select", let expected = selectionGeneration, self.subtitleSelectionGeneration != expected {
                        return
                    }
                    self.addDownloadedSubtitle(at: localPath, flag: currentFlag, on: handle)
                    return
                }
                let fileManager = FileManager.default
                let downloadDir = self.subtitleDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                do {
                    try fileManager.createDirectory(at: downloadDir, withIntermediateDirectories: true)
                    let localFileURL = downloadDir.appendingPathComponent(MpvTlsOptions.subtitleFilename(for: subURL))
                    try fileManager.moveItem(at: location, to: localFileURL)
                    self.subtitleLocalToOriginalURL[localFileURL.path] = originalURL
                    self.addDownloadedSubtitle(at: localFileURL.path, flag: currentFlag, on: handle)
                } catch {
                    try? fileManager.removeItem(at: downloadDir)
                    Logger.shared.log("Could not save a downloaded subtitle (error \((error as NSError).code))", type: "Warn")
                }
            }.resume()
            return
        }
        completion()
    }
    
    // MARK: - Subtitle Positioning
    
    func setSubtitlePosition(_ position: Int) {
        onQueue { [weak self] in
            self?.subtitleStyle.position = Double(position)
            self?.applySubtitleLayout()
        }
    }
    
    func setSubtitleScale(_ scale: Double) {
        onQueue { [weak self] in
            self?.subtitleStyle.scale = scale
            self?.applySubtitleLayout()
        }
    }

    func setSubtitleDelay(_ seconds: Double) {
        setProperty(name: "sub-delay", value: String(seconds))
    }

    func setAudioDelay(_ seconds: Double) {
        setProperty(name: "audio-delay", value: String(seconds))
    }

    func setVolumeBoost(_ percent: Int) {
        // Softvol gain: 100 = neutral, above amplifies. volume-max defaults
        // to 130, so lift the ceiling first or 150/200% writes get clamped.
        setProperty(name: "volume-max", value: "200")
        setProperty(name: "volume", value: String(percent))
    }

    /// Speech-clarity EQ ("dialogue boost"): cut the low rumble where scores
    /// and explosions live, lift the 2-3kHz presence band where consonants
    /// live. EQ rather than a compressor because MPVKit's trimmed FFmpeg
    /// build ships no dynaudnorm/loudnorm/acompressor — `equalizer` (lavfi)
    /// is available. Gains are modest and net-neutral-ish so the float path
    /// cannot clip.
    func setDialogueBoost(_ enabled: Bool) {
        if enabled {
            setProperty(
                name: "af",
                value: "lavfi=[equalizer=f=100:t=q:w=1.2:g=-6,equalizer=f=2800:t=q:w=1.2:g=5]"
            )
        } else {
            setProperty(name: "af", value: "")
        }
    }

    /// Accessibility mono downmix — collapses all channels to a single one so
    /// both ears hear the full mix. "auto-safe" is mpv's default layout pick.
    func setMonoDownmix(_ enabled: Bool) {
        setProperty(name: "audio-channels", value: enabled ? "mono" : "auto-safe")
    }
    
    func setSubtitleMarginY(_ margin: Int) {
        onQueue { [weak self] in
            self?.subtitleStyle.marginY = Double(margin)
            self?.applySubtitleLayout()
        }
    }
    
    func setSubtitleAlignX(_ alignment: String) {
        setProperty(name: "sub-align-x", value: alignment)
    }
    
    func setSubtitleAlignY(_ alignment: String) {
        onQueue { [weak self] in
            self?.subtitleStyle.alignmentY = alignment
            self?.setProperty(name: "sub-align-y", value: alignment)
            self?.applySubtitleLayout()
        }
    }
    
    func setSubtitleStyle(config: [String: Any]) {
        let isDyslexic = (config["font"] as? String) == "opendyslexic"

        if let fontSize = config["fontSize"] as? Int {
            let size = isDyslexic ? fontSize + 20 : fontSize
            setProperty(name: "sub-font-size", value: String(size))
        } else if let fontSizeDouble = config["fontSize"] as? Double {
            let size = isDyslexic ? Int(fontSizeDouble) + 20 : Int(fontSizeDouble)
            setProperty(name: "sub-font-size", value: String(size))
        }

        if let color = config["color"] as? String {
            setProperty(name: "sub-color", value: color)
        }

        if let font = config["font"] as? String {
            setProperty(name: "sub-font", value: Self.mpvSubtitleFont(font))
        }

        if let background = config["background"] as? String {
            if background.isEmpty {
                setProperty(name: "sub-border-style", value: "outline-and-shadow")
                setProperty(name: "sub-shadow-offset", value: "1")
                setProperty(name: "sub-border-size", value: "3")
            } else {
                setProperty(name: "sub-back-color", value: background)
                setProperty(name: "sub-border-style", value: "background-box")
                let padding: Int
                if let pInt = config["backgroundPadding"] as? Int {
                    padding = pInt
                } else if let pDouble = config["backgroundPadding"] as? Double {
                    padding = Int(pDouble)
                } else {
                    padding = 12
                }
                let finalPadding = isDyslexic ? padding / 2 : padding
                setProperty(name: "sub-shadow-offset", value: String(finalPadding))
                setProperty(name: "sub-border-size", value: "0")
            }
        }
    }

    func setSubtitleFontSize(_ size: Int) {
        setProperty(name: "sub-font-size", value: String(size))
    }

    func setSubtitleBackgroundColor(_ color: String) {
        setProperty(name: "sub-back-color", value: color)
    }

    func setSubtitleBorderStyle(_ style: String) {
        // "outline-and-shadow" (default) or "background-box" (enables background color)
        setProperty(name: "sub-border-style", value: style)
    }

    func setSubtitleAssOverride(_ mode: String) {
        setProperty(name: "sub-ass-override", value: mode == "no" ? "scale" : mode)
    }

    // MARK: - Audio Track Controls

    /// Non-blocking track enumeration; the completion fires on the mpv work
    /// queue (see getSubtitleTracks).
    func getAudioTracks(completion: @escaping ([[String: Any]]) -> Void) {
        onQueue { [weak self] in
            completion(self?.getAudioTracksOnQueue() ?? [])
        }
    }

    private func getAudioTracksOnQueue() -> [[String: Any]] {
        guard let handle = mpv else {
            Logger.shared.log("getAudioTracks: mpv handle is nil", type: "Warn")
            return []
        }
        var tracks: [[String: Any]] = []
        
        var trackCount: Int64 = 0
        getProperty(handle: handle, name: "track-list/count", format: MPV_FORMAT_INT64, value: &trackCount)
        
        for i in 0..<trackCount {
            guard let trackType = getStringProperty(handle: handle, name: "track-list/\(i)/type"),
                  trackType == "audio" else { continue }
            
            var trackId: Int64 = 0
            guard getProperty(handle: handle, name: "track-list/\(i)/id", format: MPV_FORMAT_INT64, value: &trackId) >= 0 else { continue }

            var track: [String: Any] = ["id": Int(trackId)]
            
            if let title = getStringProperty(handle: handle, name: "track-list/\(i)/title") {
                track["title"] = title
            }
            
            if let lang = getStringProperty(handle: handle, name: "track-list/\(i)/lang") {
                track["lang"] = lang
            }
            
            if let codec = getStringProperty(handle: handle, name: "track-list/\(i)/codec") {
                track["codec"] = codec
            }
            
            var channels: Int64 = 0
            getProperty(handle: handle, name: "track-list/\(i)/audio-channels", format: MPV_FORMAT_INT64, value: &channels)
            if channels > 0 {
                track["channels"] = Int(channels)
            }
            
            var selected: Int32 = 0
            getProperty(handle: handle, name: "track-list/\(i)/selected", format: MPV_FORMAT_FLAG, value: &selected)
            track["selected"] = selected != 0
            
            Logger.shared.log("getAudioTracks: found audio track id=\(trackId), title=\(track["title"] ?? "none"), lang=\(track["lang"] ?? "none")", type: "Info")
            tracks.append(track)
        }
        
        Logger.shared.log("getAudioTracks: returning \(tracks.count) audio tracks", type: "Info")
        return tracks
    }
    
    func setAudioTrack(_ trackId: Int) {
        guard mpv != nil else {
            Logger.shared.log("setAudioTrack: mpv handle is nil", type: "Warn")
            return
        }
        Logger.shared.log("setAudioTrack: setting aid to \(trackId)", type: "Info")
        setProperty(name: "aid", value: String(trackId))
    }
    
    func getCurrentAudioTrack(completion: @escaping (Int) -> Void) {
        onQueue { [weak self] in
            guard let self, let handle = self.mpv else { return completion(0) }
            var aid: Int64 = 0
            self.getProperty(handle: handle, name: "aid", format: MPV_FORMAT_INT64, value: &aid)
            completion(Int(aid))
        }
    }

    // MARK: - HDR Detection

    /// Detects the HDR mode of the currently playing video by reading mpv properties
    private func detectHDRMode(requireActiveVideo: Bool = false) {
        guard let handle = mpv else { return }

        if requireActiveVideo {
            var width: Int64 = 0
            guard !isLoadPending,
                  getProperty(handle: handle, name: "video-params/w", format: MPV_FORMAT_INT64, value: &width) >= 0,
                  width > 0 else {
                return
            }
        }

        // Get video color properties
        let primaries = getStringProperty(handle: handle, name: "video-params/primaries")
        let gamma = getStringProperty(handle: handle, name: "video-params/gamma")

        // Get FPS for display criteria
        var fps: Double = 0
        getProperty(handle: handle, name: "container-fps", format: MPV_FORMAT_DOUBLE, value: &fps)
        guard let result = displayCriteriaDetector.update(primaries: primaries, gamma: gamma, fps: fps) else {
            return
        }

        Logger.shared.log("HDR Detection - primaries: \(primaries ?? "nil"), gamma: \(gamma ?? "nil"), fps: \(result.fps)", type: "Info")
        Logger.shared.log("HDR Detection - detected mode: \(result.mode)", type: "Info")

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.delegate?.renderer(self, didDetectHDRMode: result.mode, fps: result.fps)
        }
    }

    // MARK: - Technical Info

    /// Non-blocking stats snapshot; the completion fires on the mpv work
    /// queue (see getSubtitleTracks).
    func getTechnicalInfo(completion: @escaping ([String: Any]) -> Void) {
        onQueue { [weak self] in
            completion(self?.getTechnicalInfoOnQueue() ?? [:])
        }
    }

    private func getTechnicalInfoOnQueue() -> [String: Any] {
        guard let handle = mpv else { return [:] }

        var info: [String: Any] = [:]

        // Video dimensions
        var videoWidth: Int64 = 0
        var videoHeight: Int64 = 0
        if getProperty(handle: handle, name: "video-params/w", format: MPV_FORMAT_INT64, value: &videoWidth) >= 0 {
            info["videoWidth"] = Int(videoWidth)
        }
        if getProperty(handle: handle, name: "video-params/h", format: MPV_FORMAT_INT64, value: &videoHeight) >= 0 {
            info["videoHeight"] = Int(videoHeight)
        }

        // Video codec
        if let videoCodec = getStringProperty(handle: handle, name: "video-format") {
            info["videoCodec"] = videoCodec
        }

        // Audio codec
        if let audioCodec = getStringProperty(handle: handle, name: "audio-codec-name") {
            info["audioCodec"] = audioCodec
        }

        // FPS (container fps)
        var fps: Double = 0
        if getProperty(handle: handle, name: "container-fps", format: MPV_FORMAT_DOUBLE, value: &fps) >= 0 && fps > 0 {
            info["fps"] = fps
        }

        // Video bitrate (bits per second)
        var videoBitrate: Int64 = 0
        if getProperty(handle: handle, name: "video-bitrate", format: MPV_FORMAT_INT64, value: &videoBitrate) >= 0 && videoBitrate > 0 {
            info["videoBitrate"] = Int(videoBitrate)
        }

        // Audio bitrate (bits per second)
        var audioBitrate: Int64 = 0
        if getProperty(handle: handle, name: "audio-bitrate", format: MPV_FORMAT_INT64, value: &audioBitrate) >= 0 && audioBitrate > 0 {
            info["audioBitrate"] = Int(audioBitrate)
        }

        // Demuxer cache duration (seconds of video buffered)
        var cacheSeconds: Double = 0
        if getProperty(handle: handle, name: "demuxer-cache-duration", format: MPV_FORMAT_DOUBLE, value: &cacheSeconds) >= 0 {
            info["cacheSeconds"] = cacheSeconds
        }

        // Configured cache limits — read back from mpv to confirm user
        // settings actually took effect. mpv stores byte sizes as int64
        // (bytes); convert to MiB for display.
        var demuxerMaxBytes: Int64 = 0
        if getProperty(handle: handle, name: "demuxer-max-bytes", format: MPV_FORMAT_INT64, value: &demuxerMaxBytes) >= 0 {
            info["demuxerMaxBytes"] = Int(demuxerMaxBytes / (1024 * 1024))
        }
        var demuxerMaxBackBytes: Int64 = 0
        if getProperty(handle: handle, name: "demuxer-max-back-bytes", format: MPV_FORMAT_INT64, value: &demuxerMaxBackBytes) >= 0 {
            info["demuxerMaxBackBytes"] = Int(demuxerMaxBackBytes / (1024 * 1024))
        }
        var cacheSecsLimit: Double = 0
        if getProperty(handle: handle, name: "cache-secs", format: MPV_FORMAT_DOUBLE, value: &cacheSecsLimit) >= 0 {
            info["cacheSecsLimit"] = cacheSecsLimit
        }

        // Dropped frames
        var droppedFrames: Int64 = 0
        if getProperty(handle: handle, name: "frame-drop-count", format: MPV_FORMAT_INT64, value: &droppedFrames) >= 0 {
            info["droppedFrames"] = Int(droppedFrames)
        }

        // Active video output driver
        if let voDriver = getStringProperty(handle: handle, name: "vo") {
            info["voDriver"] = voDriver
        }

        // Active hardware decoder
        if let hwdec = getStringProperty(handle: handle, name: "hwdec-current") {
            info["hwdec"] = hwdec
        }

        // Estimated video output fps (post-filter)
        var estimatedVfFps: Double = 0
        if getProperty(handle: handle, name: "estimated-vf-fps", format: MPV_FORMAT_DOUBLE, value: &estimatedVfFps) >= 0 && estimatedVfFps > 0 {
            info["estimatedVfFps"] = estimatedVfFps
        }

        return info
    }
}

private final class SubtitleRedirectDelegate: NSObject, URLSessionTaskDelegate {
    private let videoURL: URL?
    private let headerNames: [String]

    init(videoURL: URL?, headerNames: [String]) {
        self.videoURL = videoURL
        self.headerNames = headerNames
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        guard let target = request.url, let scheme = target.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            completionHandler(nil)
            return
        }
        let staysOnVideoOrigin = response.url.map { MpvTlsOptions.sameOrigin($0, target) } == true
            && videoURL.map { MpvTlsOptions.sameOrigin($0, target) } == true
        // URLSession can drop Authorization on a same-origin redirect. Restore
        // only headers present on the previous request, even if a chain returns to the video origin.
        let previous = staysOnVideoOrigin ? task.currentRequest : nil
        var redirected = request
        for name in headerNames {
            redirected.setValue(previous?.value(forHTTPHeaderField: name), forHTTPHeaderField: name)
        }
        completionHandler(redirected)
    }
}
