import AVFAudio
import AVFoundation
import ExpoModulesCore
import MediaPlayer
import UIKit

// This view will be used as a native component. Make sure to inherit from `ExpoView`
// to apply the proper styling (e.g. border radius and shadows).
//
// The view is a thin host over MPVPlayerEngine (PlayerEngine.swift), which owns
// the display layer, renderer, PiP, Now Playing and the audio session. The
// presented native player (NativePlayer/) shares the same engine; this view's
// job is only RN embedding: layer hosting, layout, and mapping engine delegate
// callbacks 1:1 onto the JS EventDispatchers.
class MpvPlayerView: ExpoView {
	private let engine: PlayerEngine = MPVPlayerEngine()
	private var videoContainer: UIView!
	let onLoad = EventDispatcher()
	let onPlaybackStateChange = EventDispatcher()
	let onProgress = EventDispatcher()
	let onError = EventDispatcher()
	let onTracksReady = EventDispatcher()
	let onPictureInPictureChange = EventDispatcher()
	let onPlaybackEnd = EventDispatcher()
	/// From AVKit's "did start" to its "did stop": a locked screen only hides the window.
	private var isInPictureInPicture = false
	/// Apple TV only: Menu was pressed while `takesMenuPress` was on.
	let onMenuPress = EventDispatcher()
	#if os(tvOS)
	private let menuPressCatcher = MenuPressCatcher()
	private var pendingDisplayCriteria: (mode: HDRMode, fps: Float)?
	#endif

	required init(appContext: AppContext? = nil) {
		super.init(appContext: appContext)
		setupView()
	}

	private func setupView() {
		clipsToBounds = true
		backgroundColor = .black

		videoContainer = UIView()
		videoContainer.translatesAutoresizingMaskIntoConstraints = false
		videoContainer.backgroundColor = .black
		videoContainer.clipsToBounds = true
		addSubview(videoContainer)

		engine.delegate = self
		// Off until the backgroundPlayback prop turns it on: a clip shown in
		// the app must not take the audio session or arm picture in picture.
		engine.backgroundPlayback = false
		engine.displayLayer.frame = bounds
		engine.displayLayer.contentsScale = contentScaleFactor
		videoContainer.layer.addSublayer(engine.displayLayer)

		NSLayoutConstraint.activate([
			videoContainer.topAnchor.constraint(equalTo: topAnchor),
			videoContainer.leadingAnchor.constraint(equalTo: leadingAnchor),
			videoContainer.trailingAnchor.constraint(equalTo: trailingAnchor),
			videoContainer.bottomAnchor.constraint(equalTo: bottomAnchor)
		])

		do {
			try engine.start()
		} catch {
			onError(["error": "Failed to start renderer: \(error.localizedDescription)"])
		}
		// Pause-on-background for tvOS now lives in MPVPlayerEngine so the
		// presented native player gets it too.
		#if os(tvOS)
		menuPressCatcher.onPress = { [weak self] in self?.onMenuPress([:]) }
		#endif
	}

	override func layoutSubviews() {
		super.layoutSubviews()
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		engine.displayLayer.frame = videoContainer.bounds
		engine.displayLayer.contentsScale = contentScaleFactor
		engine.displayLayer.isHidden = false
		engine.displayLayer.opacity = 1.0
		engine.syncSubtitleLayerFrame()
		CATransaction.commit()
	}

	override func didMoveToWindow() {
		super.didMoveToWindow()
		engine.setPictureInPictureHostVisible(window != nil)
		#if os(tvOS)
		if window != nil, let pending = pendingDisplayCriteria {
			setDisplayCriteria(for: pending.mode, fps: pending.fps)
		}
		menuPressCatcher.attach(from: self)
		#endif
	}

	func setTakesMenuPress(_ takes: Bool) {
		#if os(tvOS)
		menuPressCatcher.request(takes, from: self)
		#endif
	}

	// MARK: - Now Playing Info

	func setNowPlayingMetadata(_ metadata: [String: String], artworkHeaders: [String: String]? = nil) {
		engine.setNowPlayingMetadata(metadata, artworkHeaders: artworkHeaders)
	}

	func loadVideo(config: VideoLoadConfig) {
		engine.loadVideo(config: config)
	}

	/// The source prop's config, loaded once every prop of the update is in
	/// (OnViewDidUpdateProps): props apply in no fixed order, and the load has
	/// to know whether this view plays in the background.
	private var pendingLoad: VideoLoadConfig?

	func setPendingLoad(_ config: VideoLoadConfig) {
		pendingLoad = config
	}

	func loadPendingVideo() {
		guard let config = pendingLoad else { return }
		pendingLoad = nil
		loadVideo(config: config)
	}

	func setBackgroundPlayback(_ enabled: Bool) {
		engine.backgroundPlayback = enabled
	}

	// Convenience method for simple loads
	func loadVideo(url: URL, headers: [String: String]? = nil) {
		loadVideo(config: VideoLoadConfig(url: url, headers: headers))
	}

	func play() {
		engine.play()
	}

	func pause() {
		engine.pause()
	}

	/// Synchronously stop and destroy the mpv instance + decoder before the
	/// next screen mounts. See MPVPlayerEngine.destroy() for the full
	/// remount/restart rationale.
	func destroy() {
		engine.destroy()
	}

	func seekTo(position: Double) {
		engine.seekTo(position: position)
	}

	func seekBy(offset: Double) {
		engine.seekBy(offset: offset)
	}

	func setSpeed(speed: Double) {
		engine.setSpeed(speed: speed)
	}

	func setMute(muted: Bool) {
		engine.setMute(muted)
	}

	func getSpeed() -> Double {
		return engine.getSpeed()
	}

	func isPaused() -> Bool {
		return engine.isPaused()
	}

	func getCurrentPosition() -> Double {
		return engine.getCurrentPosition()
	}

	func getDuration() -> Double {
		return engine.getDuration()
	}

	// MARK: - Picture in Picture

	func startPictureInPicture() {
		engine.startPictureInPicture()
	}

	func stopPictureInPicture() {
		engine.stopPictureInPicture()
	}

	func isPictureInPictureSupported() -> Bool {
		return engine.isPictureInPictureSupported()
	}

	func isPictureInPictureActive() -> Bool {
		return engine.isPictureInPictureActive()
	}

	// MARK: - Subtitle Controls

	/// Completion fires on the mpv work queue (see MPVLayerRenderer.onQueue —
	/// the blocking reads must never run on this view's main thread).
	func getSubtitleTracks(completion: @escaping ([[String: Any]]) -> Void) {
		engine.getSubtitleTracks(completion: completion)
	}

	func setSubtitleTrack(_ trackId: Int) {
		engine.setSubtitleTrack(trackId)
	}

	func disableSubtitles() {
		engine.disableSubtitles()
	}

	func getCurrentSubtitleTrack(completion: @escaping (Int) -> Void) {
		engine.getCurrentSubtitleTrack(completion: completion)
	}

	func addSubtitleFile(url: String, select: Bool = true) {
		engine.addSubtitleFile(url: url, select: select)
	}

	// MARK: - Audio Track Controls

	/// Completion fires on the mpv work queue (see getSubtitleTracks).
	func getAudioTracks(completion: @escaping ([[String: Any]]) -> Void) {
		engine.getAudioTracks(completion: completion)
	}

	func setAudioTrack(_ trackId: Int) {
		engine.setAudioTrack(trackId)
	}

	func getCurrentAudioTrack(completion: @escaping (Int) -> Void) {
		engine.getCurrentAudioTrack(completion: completion)
	}

	// MARK: - Subtitle Positioning

	func setSubtitlePosition(_ position: Int) {
		engine.setSubtitlePosition(position)
	}

	func setSubtitleScale(_ scale: Double) {
		engine.setSubtitleScale(scale)
	}

	func setSubtitleDelay(_ seconds: Double) {
		engine.setSubtitleDelay(seconds)
	}

	func setSubtitleMarginY(_ margin: Int) {
		engine.setSubtitleMarginY(margin)
	}

	func setSubtitleAlignX(_ alignment: String) {
		engine.setSubtitleAlignX(alignment)
	}

	func setSubtitleAlignY(_ alignment: String) {
		engine.setSubtitleAlignY(alignment)
	}

	func setSubtitleFontSize(_ size: Int) {
		engine.setSubtitleFontSize(size)
	}

	func setSubtitleStyle(config: [String: Any]) {
		engine.setSubtitleStyle(config: config)
	}

	func setSubtitleBackgroundColor(_ color: String) {
		engine.setSubtitleBackgroundColor(color)
	}

	func setSubtitleBorderStyle(_ style: String) {
		engine.setSubtitleBorderStyle(style)
	}

	func setSubtitleAssOverride(_ mode: String) {
		engine.setSubtitleAssOverride(mode)
	}

	// MARK: - Video Scaling

	func setZoomedToFill(_ zoomed: Bool) {
		engine.setZoomedToFill(zoomed)
	}

	func isZoomedToFill() -> Bool {
		return engine.isZoomedToFill()
	}

	// MARK: - Technical Info

	/// Completion fires on the mpv work queue (see getSubtitleTracks).
	func getTechnicalInfo(completion: @escaping ([String: Any]) -> Void) {
		engine.getTechnicalInfo(completion: completion)
	}

	deinit {
		#if os(tvOS)
		resetDisplayCriteria()
		#endif
		engine.shutdown()
	}
}

// MARK: - PlayerEngineDelegate

extension MpvPlayerView: PlayerEngineDelegate {
	func engine(_ engine: TransportEngine, didLoad config: VideoLoadConfig) {
		onLoad(["url": config.url.absoluteString])
	}

	func engine(_ engine: TransportEngine, didUpdateProgress position: Double, duration: Double, cacheSeconds: Double) {
		onProgress([
			"position": position,
			"duration": duration,
			"progress": duration > 0 ? position / duration : 0,
			"cacheSeconds": cacheSeconds,
		])
	}

	func engine(_ engine: TransportEngine, didChangePause isPaused: Bool) {
		onPlaybackStateChange([
			"isPaused": isPaused,
			"isPlaying": !isPaused,
			// mpv plays as it starts, until the pause of a stream that opens paused.
			"isRequested": isPaused != engine.intendedPlayState,
		])
	}

	func engine(_ engine: TransportEngine, didChangeLoading isLoading: Bool) {
		onPlaybackStateChange([
			"isLoading": isLoading,
		])
	}

	func engine(_ engine: TransportEngine, didBecomeReadyToSeek ready: Bool) {
		onPlaybackStateChange([
			"isReadyToSeek": ready,
			// mpv reports a play or pause asked for just before only after this.
			"isPaused": !engine.intendedPlayState,
		])
	}

	func engine(_ engine: TransportEngine, didBecomeTracksReady ready: Bool) {
		onTracksReady([:])
	}

	func engine(_ engine: TransportEngine, didChangePictureInPicture isActive: Bool) {
		isInPictureInPicture = isActive
		onPictureInPictureChange(["isActive": isActive])
	}

	func engine(_ engine: TransportEngine, didFailWithError message: String) {
		onError(["error": message])
	}

	func engine(_ engine: TransportEngine, didDetectHDRMode mode: HDRMode, fps: Double) {
		#if os(tvOS)
		setDisplayCriteria(for: mode, fps: Float(fps))
		#endif
	}

	func engineDidReachEnd(_ engine: TransportEngine) {
		// On screen, the JS controls go on to the next episode from here. They are
		// not up behind a picture in picture window, and mpv has let go of the file:
		// JS closes that window, unless the video is on its way back to the player.
		let isReturning = self.engine.isPictureInPictureStopping && self.engine.pictureInPictureStopIsRestore
		onPlaybackEnd([
			"isInPictureInPicture": isInPictureInPicture && !isReturning,
			"isPictureInPictureStarting": self.engine.isPictureInPictureStarting
		])
	}
}

// MARK: - tvOS Display Criteria

#if os(tvOS)
import AVKit

extension MpvPlayerView {
	/// Sets the preferred dynamic range and refresh rate on tvOS
	func setDisplayCriteria(for hdrMode: HDRMode, fps: Float) {
		pendingDisplayCriteria = (hdrMode, fps)
		guard #available(tvOS 17.0, *) else {
			print("🎬 HDR: AVDisplayCriteria requires tvOS 17.0+")
			return
		}

		guard let window = self.window else {
			print("🎬 HDR: No window available for display criteria")
			return
		}

		let manager = window.avDisplayManager

		guard fps > 0, let formatDescription = DisplayFormatDescriptionFactory.createFormatDescription(for: hdrMode) else {
			print("🎬 HDR: No display criteria for \(hdrMode), fps: \(fps)")
			manager.preferredDisplayCriteria = nil
			pendingDisplayCriteria = nil
			return
		}

		print("🎬 HDR: Setting display criteria to \(hdrMode), fps: \(fps)")
		manager.preferredDisplayCriteria = AVDisplayCriteria(
			refreshRate: fps,
			formatDescription: formatDescription
		)
		pendingDisplayCriteria = nil
	}

	/// Resets display criteria when playback ends
	func resetDisplayCriteria() {
		pendingDisplayCriteria = nil
		guard #available(tvOS 17.0, *) else { return }
		guard let window = self.window else { return }
		print("🎬 HDR: Resetting display criteria")
		window.avDisplayManager.preferredDisplayCriteria = nil
	}
}
#endif
