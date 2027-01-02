import AVFAudio
import AVFoundation
import AVKit
import CoreMedia
import MediaPlayer
import UIKit

/// Non-UI playback engine: owns the display layer, the libmpv renderer, PiP,
/// Now Playing and the audio session. Hosts are responsible only for putting
/// `displayLayer` into a layer tree and keeping its frame updated.
final class MPVPlayerEngine: NSObject, PlayerEngine {
	weak var delegate: PlayerEngineDelegate?

	/// Hosts add this to their layer tree and update its frame on layout.
	private let keepingLayer = FrameKeepingDisplayLayer()
	var displayLayer: AVSampleBufferDisplayLayer { keepingLayer }
	/// None during a seek, nor while the next film opens: the one kept is from where playback was, and the
	/// position is already where it goes.
	var latestFrame: CVPixelBuffer? { isOpening || renderer?.isSeeking == true ? nil : keepingLayer.latestFrame }
	/// From just before a load until its first picture. Main thread.
	private var isOpening = false

	private var renderer: MPVLayerRenderer?
	private var pipController: PiPController?
	/// What destroy() closed: the next controller waits until its window is gone.
	private let closingPictureInPicture = ClosingPictureInPicture()
	private let nowPlayingManager = MPVNowPlayingManager.shared
	private let audioSession = PlayerAudioSession.shared

	private var currentURL: URL?
	private var currentLoop = false
	/// A Live TV channel: Now Playing, the lock screen and the PiP window offer
	/// no seek and no duration for it.
	private var currentIsLive = false
	private var cachedPosition: Double = 0
	private var cachedDuration: Double = 0
	private var loadGeneration: UInt = 0
	/// Main thread: positions of a replaced file dropped since the last current one.
	private var droppedReplacedFileUpdates = 0
	private(set) var intendedPlayState: Bool = false
	private var _isZoomedToFill: Bool = false
	private var isShutDown = false
	/// Off for a view that only shows a clip (the subtitle preview): it takes
	/// no audio session, so the user's music keeps playing, and offers no lock
	/// screen controls and no automatic picture in picture. The presented
	/// player keeps it on.
	var backgroundPlayback = true {
		didSet {
			guard backgroundPlayback != oldValue else { return }
			applyBackgroundPlayback()
		}
	}
	/// Set once this engine took the shared audio session or the remote
	/// commands: an engine that never did leaves them alone when it closes.
	private var tookMediaSession = false
	// Outside the iOS block below: the PiP delegate that sets these compiles
	// on tvOS too, where it is never called.
	/// True while the delegate hears that PiP stopped, when the user asked to
	/// return to the app. False when the PiP window was simply closed.
	private(set) var pictureInPictureStopIsRestore = false
	/// True from AVKit announcing that PiP will stop until it has stopped.
	private(set) var isPictureInPictureStopping = false
	private var pipStart = PictureInPictureStart.idle
	/// Automatic PiP can still be starting when the app enters the background.
	var isPictureInPictureStarting: Bool { pipStart == .starting }
	/// Set as the player's button asks AVKit for the window, read by the "will start" that follows: AVKit starts it
	/// on its own too, as the app leaves.
	private var isPictureInPictureRequested = false
	#if os(iOS)
	/// The video's return from picture in picture, see `PictureInPictureHandoff`.
	private var pictureInPictureHandoff: PictureInPictureHandoff?
	private var pictureInPictureHandoffLink: CADisplayLink?
	private var pictureInPictureHandoffPhase = PictureInPictureHandoff.Phase.waiting
	private var isPictureInPictureHostVisible = false
	private var hasRenderedFirstFrame = false
	private var pictureInPictureAutoStartEnabled = false
	private let pictureInPictureAvailability = PictureInPictureAvailability()
	/// From willEnterForeground to the next didBecomeActive.
	private var isReturningFromBackground = false
	#endif

	override init() {
		super.init()

		displayLayer.videoGravity = .resizeAspect
		#if !os(tvOS)
		if #available(iOS 17.0, *) {
			displayLayer.wantsExtendedDynamicRangeContent = true
		}
		#endif
		displayLayer.backgroundColor = UIColor.black.cgColor

		renderer = MPVLayerRenderer(displayLayer: displayLayer)
		renderer?.delegate = self
		renderer?.isPictureInPictureActive = { [weak self] in self?.isPictureInPictureActive() ?? false }

		NotificationCenter.default.addObserver(
			self, selector: #selector(handleAudioSessionInterruption),
			name: AVAudioSession.interruptionNotification, object: nil)

		#if os(iOS)
		NotificationCenter.default.addObserver(
			self, selector: #selector(handleDidBecomeActive),
			name: UIApplication.didBecomeActiveNotification, object: nil)
		NotificationCenter.default.addObserver(
			self, selector: #selector(handleWillEnterForeground),
			name: UIApplication.willEnterForegroundNotification, object: nil)
		NotificationCenter.default.addObserver(
			self, selector: #selector(handleWillResignActive),
			name: UIApplication.willResignActiveNotification, object: nil)
		NotificationCenter.default.addObserver(
			self, selector: #selector(handleProtectedDataDidBecomeAvailable),
			name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
		#endif

		// tvOS has no windowed/minimized state: leaving the app backgrounds it
		// outright. The `audio` background mode keeps our `.playback` session
		// alive across that, so mpv would go on decoding audio behind the Home
		// screen with nothing on screen to stop it. Pause instead. Owned here
		// rather than by the host so BOTH hosts (RN-embedded view and presented
		// native player) inherit it.
		#if os(tvOS)
		NotificationCenter.default.addObserver(
			self, selector: #selector(handleDidEnterBackground),
			name: UIApplication.didEnterBackgroundNotification, object: nil)
		#endif
	}

	#if os(iOS)
	@objc private func handleDidBecomeActive() {
		guard !isShutDown else { return }
		// A layer that failed in the background failed because decoding was not
		// allowed there, not because of the stream: the next failure starts a
		// new run of decoder resets.
		renderer?.resetDecoderRecoveryBudget()
		renderer?.retryVideoToolboxAfterWake(.foreground)
		let returning = isReturningFromBackground
		isReturningFromBackground = false
		if !isPictureInPictureActive() {
			renderer?.restoreSubtitlesAfterForeground()
		} else if returning {
			bringPlayerBackFromPictureInPicture()
		}
	}

	@objc private func handleWillResignActive() {
		renderer?.cancelVideoToolboxWakeRetry(.foreground)
		// A restore AVKit never started would make a later close read as one.
		if !isPictureInPictureStopping {
			pictureInPictureStopIsRestore = false
		}
		// Likewise a start AVKit never answered, for the automatic one going home.
		isPictureInPictureRequested = false
	}

	@objc private func handleProtectedDataDidBecomeAvailable() {
		retryVideoToolboxInBackgroundPiP()
	}

	private func retryVideoToolboxInBackgroundPiP() {
		guard !isShutDown, isPictureInPictureActive(),
		      UIApplication.shared.applicationState != .active
		else { return }
		renderer?.retryVideoToolboxAfterWake(.pictureInPicture)
	}

	/// Only a return from the background brings the player back: Control
	/// Center or an alert must not end an in-app PiP. The stop itself waits
	/// for didBecomeActive: asked for here, while the app is still in the
	/// background, it never reached AVKit on an iPhone.
	@objc private func handleWillEnterForeground() {
		isReturningFromBackground = true
	}

	/// Back in the app, the player comes back out of its window: AVKit never
	/// stops a sample-buffer PiP on its own, and the player sat behind its
	/// "playing in picture in picture" placeholder.
	func bringPlayerBackFromPictureInPicture() {
		Logger.shared.log(
			"PiP: back in the app, stopping it (already stopping=\(isPictureInPictureStopping))",
			type: "Info")
		guard !isPictureInPictureStopping else { return }
		// The video needs the player's screen to come back to: without it, the window stays.
		askHostForScreen { [weak self] isThere in
			guard let self, isThere, !self.isPictureInPictureStopping else { return }
			// A restore, not a close: a SyncPlay member stays in its group.
			self.pictureInPictureStopIsRestore = true
			self.stopPictureInPicture()
		}
	}
	#endif

	#if os(tvOS)
	/// PiP would be the one way playback is *meant* to outlive the foreground
	/// app, so it opts out. Today that guard never fires on tvOS: AVKit never
	/// engages PiP for an AVSampleBufferDisplayLayer content source there (it
	/// reports isPictureInPictureSupported() == true but leaves
	/// isPictureInPicturePossible false forever and never calls the sample
	/// buffer playback delegate), and mpv has no AVPlayerLayer to offer
	/// instead. Kept so this stays correct if Apple ever ships the fix.
	@objc private func handleDidEnterBackground() {
		guard !isPictureInPictureActive() else { return }
		pause()
	}
	#endif

	func start() throws {
		try renderer?.start()
	}

	// MARK: - Audio Session

	// Every change to the session goes through `PlayerAudioSession`, off the
	// main thread. Nothing re-activates it after the interruption handled
	// below except the play() that resumes, which is why play() still applies
	// it every time.

	/// Not after a shutdown: a play() or an mpv callback can still arrive once
	/// the player has closed, and an activation queued behind the teardown
	/// would take the session back with no player left to give it up.
	private func activateAudioSession(completion: (() -> Void)? = nil) {
		guard !isShutDown else { return }
		guard backgroundPlayback else {
			#if os(tvOS)
			audioSession.leaveToMpv()
			#endif
			completion?()
			return
		}
		tookMediaSession = true
		audioSession.activate(completion: completion)
	}

	private func applyBackgroundPlayback() {
		setPictureInPictureAutoStartEnabled(backgroundPlayback)
		if backgroundPlayback {
			guard currentURL != nil else { return }
			if intendedPlayState { activateAudioSession() }
			setupRemoteCommands()
			syncNowPlaying(isPlaying: intendedPlayState)
		} else if tookMediaSession {
			clearNowPlayingInfo()
		}
	}

	@objc private func handleAudioSessionInterruption(_ notification: Notification) {
		guard let userInfo = notification.userInfo,
			  let typeValue = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
			  let type = AVAudioSession.InterruptionType(rawValue: typeValue) else {
			return
		}

		switch type {
		case .began:
			// Interruption began - pause the video
			print("[MPV] Audio session interrupted - pausing video")
			self.pause()

		case .ended:
			// Interruption ended - check if we should resume
			if let optionsValue = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt {
				let options = AVAudioSession.InterruptionOptions(rawValue: optionsValue)
				if options.contains(.shouldResume) {
					print("[MPV] Audio session interruption ended - can resume")
					// Don't auto-resume - let user manually resume playback
				} else {
					print("[MPV] Audio session interruption ended - should not resume")
				}
			}

		@unknown default:
			break
		}
	}

	private func setupRemoteCommands() {
		guard backgroundPlayback else { return }
		tookMediaSession = true
		nowPlayingManager.setupRemoteCommands(
			playHandler: { [weak self] in self?.requestPlaying(true) },
			pauseHandler: { [weak self] in self?.requestPlaying(false) },
			toggleHandler: { [weak self] in
				guard let self else { return }
				self.requestPlaying(!self.intendedPlayState)
			},
			seekHandler: { [weak self] time in self?.requestSeek(to: time) },
			skipForward: { [weak self] interval in self?.requestSeek(by: interval) },
			skipBackward: { [weak self] interval in self?.requestSeek(by: -interval) }
		)
	}

	// MARK: - Now Playing Info

	func setNowPlayingMetadata(_ metadata: [String: String], artworkHeaders: [String: String]? = nil) {
		guard backgroundPlayback else { return }
		print("[MPV] setNowPlayingMetadata: \(metadata["title"] ?? "nil")")
		nowPlayingManager.setMetadata(
			title: metadata["title"],
			artist: metadata["artist"],
			albumTitle: metadata["albumTitle"],
			artworkUrl: metadata["artworkUri"],
			artworkHeaders: artworkHeaders
		)
	}

	private func clearNowPlayingInfo() {
		nowPlayingManager.cleanupRemoteCommands()
		nowPlayingManager.clear()
	}

	/// Single location for Now Playing updates
	private func syncNowPlaying(isPlaying: Bool) {
		guard backgroundPlayback else { return }
		print("[MPV] syncNowPlaying: pos=\(Int(cachedPosition))s, dur=\(Int(cachedDuration))s, playing=\(isPlaying)")
		nowPlayingManager.updatePlayback(position: cachedPosition, duration: cachedDuration, isPlaying: isPlaying)
	}

	// MARK: - Loading

	func willLoadVideo() {
		isOpening = true
		keepingLayer.dropFrame()
	}

	/// - Parameter force: reload even when the URL matches the current one.
	///   The presented native player re-negotiates streams in place (burned-in
	///   subtitles, bitrate changes) where the URL can legitimately repeat.
	func loadVideo(config: VideoLoadConfig, force: Bool = false) {
		// Skip reload if the same URL, loop mode and live status are already playing.
		if !force && currentURL == config.url && currentLoop == config.loop
			&& currentIsLive == config.isLive {
			return
		}
		currentURL = config.url
		currentLoop = config.loop
		currentIsLive = config.isLive
		// The next item can load on this engine without a destroy(): its place is not the old frame's.
		endPictureInPictureHandoff()
		if backgroundPlayback {
			nowPlayingManager.setLive(config.isLive)
		}
		pipController?.setLive(config.isLive)
		closingPictureInPicture.forgetStart()
		loadGeneration &+= 1
		willLoadVideo()
		let currentLoadGeneration = loadGeneration
		#if os(iOS)
		hasRenderedFirstFrame = false
		#endif
		setPictureInPictureAutoStartEnabled(backgroundPlayback)

		let preset = PlayerPreset(
			id: .sdrRec709,
			title: "Default",
			summary: "Default playback preset",
			stream: nil,
			commands: []
		)

		// Queued ahead of the load on purpose. The renderer's load block waits
		// for pending session changes, so the playback category is in place
		// before mpv opens its audio output, which sizes itself from the route
		// the session reports at that moment.
		if config.autoplay {
			activateAudioSession()
		}

		// Pass everything to the renderer - it handles start position and external subs
		renderer?.load(
			url: config.url,
			with: preset,
			headers: config.headers,
			startPosition: config.startPosition,
			externalSubtitles: config.externalSubtitles,
			initialSubtitleId: config.initialSubtitleId,
			initialAudioId: config.initialAudioId,
			loop: config.loop,
			cacheEnabled: config.cacheEnabled,
			cacheSeconds: config.cacheSeconds,
			demuxerMaxBytes: config.demuxerMaxBytes,
			demuxerMaxBackBytes: config.demuxerMaxBackBytes,
			isLive: config.isLive,
			loadGeneration: currentLoadGeneration
		)

		// A SyncPlay late join loads paused. Remote Play and Seek must already
		// have intent handlers before the first group Unpause ever arrives.
		setupRemoteCommands()
		if config.autoplay {
			resumePlayback()
		} else {
			// mpv's pause property survives loadfile. A shared queue restart
			// must stay paused until Jellyfin's scheduled Unpause, even when
			// the previous source was playing or reached EOF while unpaused.
			pause()
		}

		delegate?.engine(self, didLoad: config)
	}

	// MARK: - Transport

	func play() {
		// Queued before the unpause, which renderer.play() holds until the
		// session is active.
		activateAudioSession()
		resumePlayback()
	}

	/// play() without the session request: loadVideo() has to make that one
	/// before the load is queued, and once is enough.
	private func resumePlayback() {
		intendedPlayState = true
		setupRemoteCommands()
		renderer?.play()
		pipController?.updatePlaybackState()
	}

	func pause() {
		intendedPlayState = false
		renderer?.pausePlayback()
		pipController?.updatePlaybackState()
	}

	/**
	 * Synchronously stop and destroy the mpv instance + decoder so memory is
	 * freed before the next screen mounts. Safe to call multiple times — the
	 * underlying renderer.stop() guards against re-entry.
	 *
	 * Cross-platform counterpart of MpvPlayerView.destroy() on Android.
	 */
	func destroy() {
		loadGeneration &+= 1
		// Release the system's single inline auto-PiP slot now; deinit is deferred
		// and would otherwise keep it claimed, blocking PiP for the next video.
		setPictureInPictureAutoStartEnabled(false)
		closingPictureInPicture.forgetStart()
		#if os(iOS)
		if let pipController {
			closingPictureInPicture.close(pipController) { [weak self] startWaited in
				if startWaited {
					self?.startPictureInPicture()
				} else {
					self?.reconcilePictureInPictureState()
				}
			}
		}
		#else
		pipController?.close()
		#endif
		pipController = nil
		// The closing window's "did stop" comes too late, if at all: the snapshot would stay over the next item.
		// After the stop, which AVKit announces inside the call: that can start a handoff.
		endPictureInPictureHandoff()
		renderer?.stop()

		// Reset state and re-create the mpv handle so a subsequent
		// loadVideo() on the SAME engine instance can actually load.
		// Without this, stop() leaves renderer.mpv == nil, and the next
		// loadVideo(config:) calls renderer.load() which early-returns
		// at `guard let handle = self.mpv else { return }` — but only
		// after flipping isLoading = true and dispatching the loading
		// delegate callback, so the JS layer is stuck in a perpetual
		// "loading" state with no actual playback.
		//
		// This path is hit by direct-player.tsx's goToNextItem()/stop(),
		// which call destroy() immediately before router.replace() to
		// the same route — Expo Router reuses the same MpvPlayerView
		// instance, so the next `source` prop update arrives on this
		// view without a remount. Engine init is otherwise the only
		// place start() is called, so without re-starting here the
		// renderer stays dead until the whole host is deallocated and
		// recreated.
		//
		// start() is idempotent (`guard !isRunning else { return }`)
		// and stop() has already nulled mpv synchronously before
		// dispatching the async mpv_terminate_destroy, so creating a
		// fresh handle here is safe even while the old handle's
		// teardown is still in flight on a background queue (libmpv
		// handles are independent).
		currentURL = nil
		currentLoop = false
		intendedPlayState = false
		do {
			try renderer?.start()
		} catch {
			delegate?.engine(self, didFailWithError: "Failed to restart renderer after destroy: \(error.localizedDescription)")
		}
	}

	/// Full teardown for hosts that are going away. Idempotent; mirrors the
	/// old MpvPlayerView.deinit ordering (PiP → renderer → layer → Now
	/// Playing → audio session). The renderer's stop() already performs
	/// mpv_terminate_destroy on a background queue — never reorder that.
	func shutdown() {
		guard !isShutDown else { return }
		isShutDown = true
		setPictureInPictureAutoStartEnabled(false)
		pipController?.close()
		pipController = nil
		endPictureInPictureHandoff()
		renderer?.stop()
		displayLayer.removeFromSuperlayer()
		keepingLayer.dropFrame()
		if tookMediaSession {
			clearNowPlayingInfo()
			audioSession.tearDown()
		}
		NotificationCenter.default.removeObserver(self)
	}

	deinit {
		shutdown()
	}

	/// Cuts short a picture in picture handoff still in progress, if there is one.
	private func endPictureInPictureHandoff() {
		#if os(iOS)
		if pictureInPictureHandoffLink != nil { finishPictureInPictureHandoff() }
		#endif
	}

	func seekTo(position: Double, exact: Bool = false) {
		// Update cached position and Now Playing immediately for smooth Control Center feedback
		cachedPosition = position
		syncNowPlaying(isPlaying: !isPaused())
		keepingLayer.dropFrame()
		renderer?.seek(to: position, exact: exact)
	}

	func seekBy(offset: Double) {
		// Update cached position and Now Playing immediately for smooth Control Center feedback
		let newPosition = max(0, min(cachedPosition + offset, cachedDuration))
		cachedPosition = newPosition
		syncNowPlaying(isPlaying: !isPaused())
		keepingLayer.dropFrame()
		renderer?.seek(by: offset)
	}

	/// Seeks from the lock screen, Control Center and PiP go through the
	/// delegate: the native player's view model owns the tracked position, the
	/// seek report and the synthetic tick, and a seek that bypasses it leaves
	/// onDismiss on the pre-seek position until the next time-pos tick and the
	/// server until the next heartbeat.
	func requestSeek(to position: Double) {
		if let delegate {
			delegate.engine(self, requestsSeekTo: position)
		} else {
			seekTo(position: position)
		}
	}

	func requestPlaying(_ playing: Bool) {
		if let delegate { delegate.engine(self, requestsPlaying: playing) }
		else if playing { play() } else { pause() }
	}

	func requestSeek(by offset: Double) {
		if let delegate {
			delegate.engine(self, requestsSeekBy: offset)
		} else {
			seekBy(offset: offset)
		}
	}

	func syncSubtitleLayerFrame() {
		renderer?.syncSubtitleLayerFrame()
	}

	func setSpeed(speed: Double) {
		renderer?.setSpeed(speed)
		pipController?.updatePlaybackState()
	}

	/// Mute playback itself, leaving the device output volume alone. The
	/// renderer retains the flag so it survives an mpv re-creation.
	func setMute(_ muted: Bool) {
		renderer?.setMute(muted)
	}

	func getSpeed() -> Double {
		return renderer?.getSpeed() ?? 1.0
	}

	func isPaused() -> Bool {
		return renderer?.isPausedState ?? true
	}

	func getCurrentPosition() -> Double {
		return cachedPosition
	}

	func getDuration() -> Double {
		return cachedDuration
	}

	/// The skip buttons of the lock screen and Control Center: the player's own
	/// skip times rather than a fixed 15 seconds.
	func setSkipIntervals(forward: Double, backward: Double) {
		nowPlayingManager.setSkipIntervals(forward: forward, backward: backward)
	}

	// MARK: - Picture in Picture

	func setPictureInPictureAutoStartEnabled(_ enabled: Bool) {
		#if os(iOS)
		pictureInPictureAutoStartEnabled = enabled
		reconcilePictureInPictureState()
		#endif
	}

	/// Off while an external display shows the video: picture in picture is
	/// impossible then, its content source detached. The controller, its
	/// delegate and the layer's timebase stay for the whole playback.
	func setPictureInPictureAvailable(_ available: Bool) {
		#if os(iOS)
		pictureInPictureAvailability.set(available)
		reconcilePictureInPictureState()
		#endif
	}

	func setPictureInPictureHostVisible(_ visible: Bool) {
		#if os(iOS)
		isPictureInPictureHostVisible = visible
		reconcilePictureInPictureState()
		#endif
		// A flush deferred while the player view had no window runs once it has one.
		if visible {
			renderer?.layerMayBeVisible()
		}
	}

	func startPictureInPicture() {
		#if os(iOS)
		guard isPictureInPictureHostVisible, hasRenderedFirstFrame else {
			Logger.shared.log(
				"PiP: start refused — hosted playback is not eligible",
				type: "Warn")
			return
		}
		// This start replaces one still waiting, and waits in its turn if the window is still closing.
		closingPictureInPicture.forgetStart()
		reconcilePictureInPictureState(allowManualStart: true)
		if closingPictureInPicture.isStartWaiting {
			Logger.shared.log("PiP: start waits for the closing window", type: "Info")
			return
		}
		#endif
		Logger.shared.log(
			"PiP: engine asked to start (duration=\(getDuration()) playing=\(!isPaused()))",
			type: "Info")
		guard let pipController else {
			Logger.shared.log(
				"PiP: start refused — hosted playback has not rendered its first frame",
				type: "Warn")
			return
		}
		// Before AVKit is asked: its "will start" can come from inside the call.
		isPictureInPictureRequested = true
		if !pipController.startPictureInPicture() { isPictureInPictureRequested = false }
	}

	func stopPictureInPicture() {
		closingPictureInPicture.forgetStart()
		pipController?.stopPictureInPicture()
	}

	/// A device capability, so one answer serves the whole process. AVKit's
	/// own answer is not free: PlayerTopBar asks from its SwiftUI body, on
	/// every evaluation, and one such call held the main thread for 4 seconds
	/// (Sentry REACT-NATIVE-FC). Resolved once, on first use, by whoever asks.
	/// Deliberately not warmed from a background queue: main would then wait
	/// on this initializer, and if AVKit needs the main thread to answer, the
	/// two wait on each other for good.
	private static let pictureInPictureSupported =
		AVPictureInPictureController.isPictureInPictureSupported()

	func isPictureInPictureSupported() -> Bool {
		return MPVPlayerEngine.pictureInPictureSupported
	}

	func isPictureInPictureActive() -> Bool {
		return pipController?.isPictureInPictureActive ?? false
	}

	#if os(iOS)
	func expirePictureInPictureStart() {
		pipStart.expire()
	}

	private func reconcilePictureInPictureState(
		allowManualStart: Bool = false
	) {
		guard !isShutDown,
			  isPictureInPictureHostVisible,
			  pictureInPictureAutoStartEnabled || allowManualStart,
			  hasRenderedFirstFrame else {
			pipController?.setAutoStartEnabled(false)
			return
		}

		if pipController == nil {
			guard closingPictureInPicture.allowsNextController(manualStart: allowManualStart) else { return }
			let controller = PiPController(
				sampleBufferDisplayLayer: displayLayer,
				delegate: self
			)
			pipController = controller
			controller.setLive(currentIsLive)
			Logger.shared.log(
				"PiP: controller prepared after hosted playback became ready "
					+ "(position=\(cachedPosition) duration=\(cachedDuration))",
				type: "Info")
			// Created while the display already shows the video: detached at once.
			pictureInPictureAvailability.controllerCreated(controller)
		}
		pipController?.setAutoStartEnabled(pictureInPictureAutoStartEnabled)
	}
	#endif

	// MARK: - Subtitle Controls

	/// Completion fires on the renderer's mpv work queue; hop to main before
	/// touching UI state.
	func getSubtitleTracks(completion: @escaping ([[String: Any]]) -> Void) {
		guard let renderer else { return completion([]) }
		renderer.getSubtitleTracks(completion: completion)
	}

	func setSubtitleTrack(_ trackId: Int) {
		renderer?.setSubtitleTrack(trackId)
	}

	func disableSubtitles() {
		renderer?.disableSubtitles()
	}

	func getCurrentSubtitleTrack(completion: @escaping (Int) -> Void) {
		guard let renderer else { return completion(0) }
		renderer.getCurrentSubtitleTrack(completion: completion)
	}

	func addSubtitleFile(url: String, select: Bool = true) {
		renderer?.addSubtitleFile(url: url, select: select)
	}

	// MARK: - Audio Track Controls

	/// Completion fires on the renderer's mpv work queue (see getSubtitleTracks).
	func getAudioTracks(completion: @escaping ([[String: Any]]) -> Void) {
		guard let renderer else { return completion([]) }
		renderer.getAudioTracks(completion: completion)
	}

	func setAudioTrack(_ trackId: Int) {
		renderer?.setAudioTrack(trackId)
	}

	func getCurrentAudioTrack(completion: @escaping (Int) -> Void) {
		guard let renderer else { return completion(0) }
		renderer.getCurrentAudioTrack(completion: completion)
	}

	// MARK: - Subtitle Positioning

	func setSubtitlePosition(_ position: Int) {
		renderer?.setSubtitlePosition(position)
	}

	func setSubtitleScale(_ scale: Double) {
		renderer?.setSubtitleScale(scale)
	}

	func setSubtitleDelay(_ seconds: Double) {
		renderer?.setSubtitleDelay(seconds)
	}

	func setAudioDelay(_ seconds: Double) {
		renderer?.setAudioDelay(seconds)
	}

	/// Software gain in percent: 100 = neutral, above amplifies (mpv softvol).
	func setVolumeBoost(_ percent: Int) {
		renderer?.setVolumeBoost(percent)
	}

	/// Speech-clarity EQ toggle (bass cut + presence boost via mpv af/lavfi).
	func setDialogueBoost(_ enabled: Bool) {
		renderer?.setDialogueBoost(enabled)
	}

	/// Accessibility mono downmix (mpv audio-channels).
	func setMonoDownmix(_ enabled: Bool) {
		renderer?.setMonoDownmix(enabled)
	}

	func setSubtitleMarginY(_ margin: Int) {
		renderer?.setSubtitleMarginY(margin)
	}

	func setSubtitleAlignX(_ alignment: String) {
		renderer?.setSubtitleAlignX(alignment)
	}

	func setSubtitleAlignY(_ alignment: String) {
		renderer?.setSubtitleAlignY(alignment)
	}

	func setSubtitleFontSize(_ size: Int) {
		renderer?.setSubtitleFontSize(size)
	}

	func setSubtitleStyle(config: [String: Any]) {
		renderer?.setSubtitleStyle(config: config)
	}

	func setSubtitleBackgroundColor(_ color: String) {
		renderer?.setSubtitleBackgroundColor(color)
	}

	func setSubtitleBorderStyle(_ style: String) {
		renderer?.setSubtitleBorderStyle(style)
	}

	func setSubtitleAssOverride(_ mode: String) {
		renderer?.setSubtitleAssOverride(mode)
	}

	// MARK: - Video Scaling

	func setZoomedToFill(_ zoomed: Bool) {
		_isZoomedToFill = zoomed
		displayLayer.videoGravity = zoomed ? .resizeAspectFill : .resizeAspect
		renderer?.syncSubtitleLayerFrame()
	}

	func isZoomedToFill() -> Bool {
		return _isZoomedToFill
	}

	// MARK: - Technical Info

	/// Completion fires on the renderer's mpv work queue (see getSubtitleTracks).
	func getTechnicalInfo(completion: @escaping ([String: Any]) -> Void) {
		guard let renderer else { return completion([:]) }
		renderer.getTechnicalInfo(completion: completion)
	}
}

// MARK: - MPVLayerRendererDelegate

extension MPVPlayerEngine: MPVLayerRendererDelegate {
	func renderer(_: MPVLayerRenderer, didUpdatePosition position: Double, duration: Double, cacheSeconds: Double, loadGeneration: UInt) {
		// Read before the latest loadVideo() reached mpv: the outgoing file's
		// clock, which JS would report under the item that replaced it.
		guard loadGeneration == self.loadGeneration else {
			droppedReplacedFileUpdates += 1
			return
		}
		// One line per load, not per tick: the app log keeps 1000 entries.
		if droppedReplacedFileUpdates > 0 {
			Logger.shared.log(
				"Dropped \(droppedReplacedFileUpdates) position update(s) from the replaced file",
				type: "Info"
			)
			droppedReplacedFileUpdates = 0
		}
		// A live stream's duration grows with every read, and picture in picture gets none for it.
		let durationChanged = !currentIsLive && abs(duration - cachedDuration) > 0.001
		cachedPosition = position
		cachedDuration = duration

		DispatchQueue.main.async { [weak self] in
			// A loadVideo() can land between the two hops.
			guard let self, loadGeneration == self.loadGeneration else { return }

			if durationChanged {
				self.pipController?.updatePlaybackState()
			}
			self.pipController?.checkRangeDrift(position: position, playing: self.intendedPlayState)

			self.delegate?.engine(self, didUpdateProgress: position, duration: duration, cacheSeconds: cacheSeconds)
		}
	}

	func renderer(_: MPVLayerRenderer, didChangePause isPaused: Bool) {
		DispatchQueue.main.async { [weak self] in
			guard let self else { return }

			print("[MPV] didChangePause: isPaused=\(isPaused), cachedDuration=\(self.cachedDuration)")
			self.pipController?.updatePlaybackState()
			self.syncNowPlaying(isPlaying: !isPaused)
			self.delegate?.engine(self, didChangePause: isPaused)
		}
	}

	func renderer(_: MPVLayerRenderer, didChangeLoading isLoading: Bool, loadGeneration: UInt) {
		DispatchQueue.main.async { [weak self] in
			// The replaced file's: a loadVideo() can land between the two hops.
			guard let self, loadGeneration == self.loadGeneration else { return }
			self.delegate?.engine(self, didChangeLoading: isLoading)
		}
	}

	func renderer(_: MPVLayerRenderer, didBecomeReadyToSeek ready: Bool, loadGeneration: UInt) {
		DispatchQueue.main.async { [weak self] in
			// As above: the replaced file's readiness would let a seek mpv drops through.
			guard let self, loadGeneration == self.loadGeneration else { return }
			self.delegate?.engine(self, didBecomeReadyToSeek: ready)
		}
	}

	func renderer(_: MPVLayerRenderer, didBecomeTracksReady ready: Bool, loadGeneration: UInt) {
		DispatchQueue.main.async { [weak self] in
			// A loadVideo() or a destroy() can land between the two hops.
			guard let self, loadGeneration == self.loadGeneration else { return }
			self.delegate?.engine(self, didBecomeTracksReady: ready)
		}
	}

	func renderer(_: MPVLayerRenderer, didDetectHDRMode mode: HDRMode, fps: Double) {
		DispatchQueue.main.async { [weak self] in
			guard let self else { return }
			self.delegate?.engine(self, didDetectHDRMode: mode, fps: fps)
		}
	}

	func renderer(_: MPVLayerRenderer, didSelectAudioOutput audioOutput: String) {
		print("[MPV] Audio output ready (\(audioOutput)), syncing Now Playing")
		// mpv leaves the session play() set alone, but sets up its own, mixable and
		// in the movie mode, when its audio unit spins up and does not find it.
		// Until ours is re-applied the system doesn't treat us as the Now Playing
		// app and drops every info update, and on iOS the movie mode takes the
		// volume away on wired headphones.
		// Only while play is asked: the event also comes for a filter change, and a
		// paused video must not stop another app. play() asks for it again.
		guard intendedPlayState else { return }
		activateAudioSession { [weak self] in
			// A shutdown in between has cleared Now Playing; leave it cleared.
			guard let self, !self.isShutDown else { return }
			self.syncNowPlaying(isPlaying: self.intendedPlayState)
		}
	}

	func rendererPlaybackDidRestart(
		_: MPVLayerRenderer,
		loadGeneration: UInt
	) {
		guard loadGeneration == self.loadGeneration else { return }
		#if os(iOS)
		hasRenderedFirstFrame = true
		reconcilePictureInPictureState()
		#endif
		// A seek landed: the position the PiP time range was built from is stale.
		DispatchQueue.main.async { [weak self] in
			guard let self, loadGeneration == self.loadGeneration else { return }
			self.isOpening = false
			self.pipController?.updatePlaybackState()
		}
	}

	func rendererDidReachEnd(_: MPVLayerRenderer, loadGeneration: UInt) {
		DispatchQueue.main.async { [weak self] in
			// The next episode is asked for as this one ends, so its loadVideo()
			// can land first: the end would then count for the next episode.
			guard let self, loadGeneration == self.loadGeneration else { return }
			self.delegate?.engineDidReachEnd(self)
		}
	}

	func renderer(_: MPVLayerRenderer, didFailToLoad message: String, loadGeneration: UInt) {
		DispatchQueue.main.async { [weak self] in
			// A loadVideo() or a destroy() can land between the two hops.
			guard let self, loadGeneration == self.loadGeneration else { return }
			// The same source must be able to load again.
			self.currentURL = nil
			self.delegate?.engine(self, didFailWithError: message)
		}
	}
}

// MARK: - PiPControllerDelegate

extension MPVPlayerEngine: PiPControllerDelegate {
	func pipController(_ controller: PiPController, willStartPictureInPicture: Bool) {
		// AVKit takes the video from the layer: it must not be hidden under an old snapshot.
		endPictureInPictureHandoff()
		let isRequested = isPictureInPictureRequested
		isPictureInPictureRequested = false
		Logger.shared.log("PiP: will start (requested=\(isRequested))", type: "Info")
		pictureInPictureStopIsRestore = false
		isPictureInPictureStopping = false
		pipStart = .starting
		// Sync timebase before PiP starts for smooth transition
		renderer?.syncTimebase()
		// Hand the window the time range for the current position
		pipController?.updatePlaybackState(force: true)

		// Reset to fit for PiP (zoomed video doesn't display correctly in PiP)
		if _isZoomedToFill {
			displayLayer.videoGravity = .resizeAspect
			renderer?.syncSubtitleLayerFrame()
		}
		delegate?.engine(self, willStartPictureInPicture: isRequested)
	}

	func pipController(_ controller: PiPController, didStartPictureInPicture: Bool) {
		Logger.shared.log("PiP: did start = \(didStartPictureInPicture)", type: "Info")
		guard pipStart.finish(opened: didStartPictureInPicture) else { return }
		// Ensure the time range matches the position when PiP starts
		pipController?.updatePlaybackState(force: true)
		// The layer may have failed after the app left and before PiP showed it.
		if didStartPictureInPicture {
			renderer?.layerMayBeVisible()
		}
		// Notify the host of the actual PiP active state. `didStartPictureInPicture`
		// is `false` when AVKit reports a failure to start, so reflect that.
		delegate?.engine(self, didChangePictureInPicture: didStartPictureInPicture)
	}

	func pipController(_ controller: PiPController, willStopPictureInPicture: Bool) {
		Logger.shared.log("PiP: will stop", type: "Info")
		#if os(iOS)
		if pictureInPictureStopIsRestore, controller === pipController {
			startPictureInPictureHandoff()
		}
		#endif
		isPictureInPictureStopping = true
		// Sync timebase before returning from PiP
		renderer?.syncTimebase()
	}

	func pipController(_ controller: PiPController, didStopPictureInPicture: Bool) {
		Logger.shared.log("PiP: did stop", type: "Info")
		#if os(iOS)
		pictureInPictureHandoff?.didStop(at: CACurrentMediaTime())
		#endif
		pipStart = .idle
		// Ensure timebase is synced after PiP ends
		renderer?.syncTimebase()
		pipController?.updatePlaybackState()

		// Restore the user's zoom preference
		if _isZoomedToFill {
			displayLayer.videoGravity = .resizeAspectFill
			renderer?.syncSubtitleLayerFrame()
		}
		// Notify the host that PiP has fully stopped so the controls overlay
		// can be re-mounted when the user returns to full screen.
		delegate?.engine(self, didChangePictureInPicture: false)
		#if os(iOS)
		// handleDidBecomeActive left them alone while the window was up.
		if pictureInPictureStopIsRestore {
			renderer?.restoreSubtitlesAfterForeground()
		}
		#endif
		pictureInPictureStopIsRestore = false
		isPictureInPictureStopping = false
	}

	func pipController(_ controller: PiPController, restoreUserInterfaceForPictureInPictureStop completionHandler: @escaping (Bool) -> Void) {
		Logger.shared.log("PiP: restore user interface requested", type: "Info")
		pictureInPictureStopIsRestore = true
		askHostForScreen { [weak self] isThere in
			Logger.shared.log("PiP: player's screen there = \(isThere)", type: "Info")
			// AVKit closes the window on a no: with no player to go back to, it is a close.
			if !isThere { self?.pictureInPictureStopIsRestore = false }
			completionHandler(isThere)
		}
	}

	private func askHostForScreen(_ completion: @escaping (Bool) -> Void) {
		guard let delegate else { return completion(true) }
		delegate.engine(self, needsScreen: completion)
	}

	/// What the host's layout sets as the display layer's opacity: 0 while a picture in
	/// picture handoff keeps the layer aside.
	var displayLayerOpacity: Float {
		#if os(iOS)
		return pictureInPictureHandoffPhase.keepsLayerAside ? 0 : 1
		#else
		return 1
		#endif
	}

	#if os(iOS)
	/// Main thread. WebKit's return from picture in picture, with our own layers: AVKit
	/// leaves the display layer with its placeholder, then black, then fades the video in
	/// over that black. The layer steps aside and its container shows the frame on display,
	/// refreshed every screen refresh so it keeps moving; the layer comes back once the
	/// video is back and faded in. Needs iOS 17.4 for the frame on display; older systems
	/// keep AVKit's own return.
	private func startPictureInPictureHandoff() {
		guard #available(iOS 17.4, *), pictureInPictureHandoffLink == nil,
			displayLayer.superlayer != nil else { return }
		pictureInPictureHandoff = PictureInPictureHandoff(willStopAt: CACurrentMediaTime())
		pictureInPictureHandoffPhase = .waiting
		// The link holds the engine until the handoff finishes, at most
		// `PictureInPictureHandoff.backstop` after the frame took the place.
		let link = CADisplayLink(target: self, selector: #selector(pictureInPictureHandoffTick))
		link.add(to: .main, forMode: .common)
		pictureInPictureHandoffLink = link
	}

	@objc private func pictureInPictureHandoffTick() {
		guard let handoff = pictureInPictureHandoff else {
			finishPictureInPictureHandoff()
			return
		}
		let phase = handoff.phase(at: CACurrentMediaTime())
		if phase == .finished {
			finishPictureInPictureHandoff()
			return
		}
		guard phase != .waiting, #available(iOS 17.4, *), let container = displayLayer.superlayer else { return }
		let frame = displayLayer.sampleBufferRenderer.displayedPixelBuffer()
		// With no frame to show, the layer stays as AVKit has it and the next tick tries again.
		if pictureInPictureHandoffPhase == .waiting && frame == nil { return }
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		// The zoom preference, not the layer's gravity: PiP holds the layer at fit until did stop.
		container.contentsGravity = _isZoomedToFill ? .resizeAspectFill : .resizeAspect
		if pictureInPictureHandoffPhase == .waiting {
			displayLayer.backgroundColor = nil
			// Or Core Animation shows an HDR frame in SDR.
			container.wantsExtendedDynamicRangeContent = displayLayer.wantsExtendedDynamicRangeContent
		}
		// The host's layout reads `displayLayerOpacity`, so it cannot show the layer meanwhile.
		displayLayer.opacity = phase.keepsLayerAside ? 0 : 1
		if let frame {
			container.contents = frame
		}
		CATransaction.commit()
		pictureInPictureHandoffPhase = phase
	}

	private func finishPictureInPictureHandoff() {
		pictureInPictureHandoffLink?.invalidate()
		pictureInPictureHandoffLink = nil
		pictureInPictureHandoff = nil
		pictureInPictureHandoffPhase = .waiting
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		displayLayer.opacity = 1
		displayLayer.backgroundColor = UIColor.black.cgColor
		displayLayer.superlayer?.contents = nil
		if #available(iOS 17.0, *) {
			displayLayer.superlayer?.wantsExtendedDynamicRangeContent = false
		}
		CATransaction.commit()
	}

	func pipController(_ controller: PiPController, didChangeVisibility visible: Bool) {
		guard controller === pipController else { return }
		if visible {
			retryVideoToolboxInBackgroundPiP()
		} else {
			renderer?.cancelVideoToolboxWakeRetry(.pictureInPicture)
		}
	}
	#endif

	func pipControllerPlay(_ controller: PiPController) {
		print("PiP play requested")
		#if os(iOS)
		retryVideoToolboxInBackgroundPiP()
		#endif
		requestPlaying(true)
	}

	func pipControllerPause(_ controller: PiPController) {
		print("PiP pause requested")
		requestPlaying(false)
	}

	func pipController(_ controller: PiPController, skipByInterval interval: CMTime) {
		let seconds = CMTimeGetSeconds(interval)
		print("PiP skip by interval: \(seconds)")
		requestSeek(by: seconds)
	}

	func pipControllerIsPlaying(_ controller: PiPController) -> Bool {
		// Use intended state to ignore transient pauses during seeking
		return intendedPlayState
	}

	func pipControllerDuration(_ controller: PiPController) -> Double {
		// mpv gives as a live stream's duration how far it has read. With none,
		// the window shows the stream as live (an infinite time range).
		return currentIsLive ? 0 : getDuration()
	}

	func pipControllerCurrentPosition(_ controller: PiPController) -> Double {
		// mpv's latest time-pos, a thread-safe read: the system asks from any thread
		return renderer?.currentPosition ?? cachedPosition
	}
}
