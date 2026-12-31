import ExpoModulesCore
import UIKit

enum PlayerDismissReason: String {
	case closeButton
	case programmatic
	case playbackEnded
	case error
	/// The connection to the TV is over (the remote player).
	case remoteEnded
	/// The TV was stopped, from its remote or a sender (the remote player).
	case remoteStopped
}

internal final class NoPresenterException: Exception, @unchecked Sendable {
	override var reason: String {
		"Could not find a view controller to present the native player from"
	}
}

/// One presentation lifecycle of the native player: owns the engine, the view
/// controller and the view model, and funnels every dismissal path through a
/// single teardown ordering (see dismiss(reason:completion:)).
final class NativePlayerSession: PresentedPlayer {
	let engine: ChromeEngine
	let acceptsJsTransport = true
	/// The screen of a local engine; nil for one without, whose surface paths do not run.
	private var rendering: RenderingEngine? { engine as? RenderingEngine }
	let viewModel = PlayerViewModel()

	private var viewController: NativePlayerViewController?
	private let emit: (String, [String: Any]) -> Void
	private let onTornDown: () -> Void
	private let presenterProvider: () -> UIViewController?
	private var isDismissing = false
	private var backgroundObserver: NSObjectProtocol?
	#if os(iOS)
	private var pipScreen = PictureInPictureScreen()
	#endif

	init(
		engine: ChromeEngine,
		emit: @escaping (String, [String: Any]) -> Void,
		onTornDown: @escaping () -> Void,
		presenterProvider: @escaping () -> UIViewController? = { nil }
	) {
		self.engine = engine
		self.emit = emit
		self.onTornDown = onTornDown
		self.presenterProvider = presenterProvider

		viewModel.engine = engine
		#if os(iOS)
		viewModel.followSystemControls()
		#endif
		viewModel.emit = emit
		viewModel.onDismissRequested = { [weak self] reason in
			self?.dismiss(reason: reason)
		}
		#if os(iOS)
		followPictureInPicture()
		#endif
		engine.delegate = viewModel
		backgroundObserver = NotificationCenter.default.addObserver(
			forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
		) { [weak self] _ in self?.viewModel.syncPlayDidEnterBackground() }
	}

	deinit {
		if let backgroundObserver { NotificationCenter.default.removeObserver(backgroundObserver) }
	}

	// MARK: - Presentation

	func present(config: PlayerPresentConfigRecord, promise: Promise) throws {
		#if os(iOS) && !targetEnvironment(macCatalyst)
		OutputPickerPresenter.shared.dismissForPlayer()
		#endif
		guard let presenter = resolvePresenter() else {
			throw NoPresenterException()
		}

		try engine.start()

		viewModel.apply(config: config)
		#if os(iOS) && !targetEnvironment(macCatalyst)
		if viewModel.capabilities.cast { followCast() }
		#endif

		let vc = NativePlayerViewController(
			engine: engine,
			viewModel: viewModel,
			lockLandscape: config.ui.orientationLock == "landscape"
		)
		vc.modalPresentationStyle = .fullScreen
		vc.modalTransitionStyle = .crossDissolve
		#if os(iOS)
		vc.modalPresentationCapturesStatusBarAppearance = true
		#endif
		viewController = vc

		// Kick the stream load off immediately so it races the rotation wait
		// and the presentation fade instead of waiting for them.
		startStream(config: config)

		presentAfterRotation(
			vc,
			from: presenter,
			waitingForLandscape: config.ui.orientationLock == "landscape",
			promise: promise
		)
	}

	#if os(iOS) && !targetEnvironment(macCatalyst)
	// The Cast button's glyph follows the receiver, and its sheet hands the video off: the sheet closes, then the view
	// model pauses here and asks JS to send the item. Remote closes this player for the remote player, asked once the
	// cross-dissolve has ended: the module refuses a player while the closing one is still on screen.
	private func followCast() {
		viewModel.followCast()
		viewModel.onOutputSheetRequested = { [weak self, weak viewModel] anchor in
			guard let viewModel else { return }
			let presenter = OutputPickerPresenter.shared
			presenter.strings = OutputPickerStrings(viewModel.outputPickerStrings)
			presenter.present(
				anchor: anchor, playingHere: viewModel.metadata?.title,
				onHandOff: { [weak viewModel] in viewModel?.requestCastHandOff() }
			) { [weak self] in
				self?.dismiss(reason: .closeButton) { RemotePlayerRequests.shared.request() }
			}
		}
	}
	#endif

	/// The JS coordinator locks the window to landscape (expo-screen-orientation)
	/// right before calling present, which starts rotating the whole app.
	/// Presenting while that rotation is in flight makes UIKit run a second
	/// rotation pass for the incoming landscape-only VC (a visible double
	/// rotate) and can leave the overlay laid out with portrait safe-area
	/// insets (top bar sitting too low). Wait until the scene reports
	/// landscape, then one extra beat for the rotation animation to finish,
	/// and present into a settled window.
	private func presentAfterRotation(
		_ vc: NativePlayerViewController,
		from presenter: UIViewController,
		waitingForLandscape: Bool,
		promise: Promise
	) {
		#if os(tvOS)
		// No interface orientation on tvOS — present immediately.
		presenter.present(vc, animated: true) {
			promise.resolve()
		}
		#else
		guard waitingForLandscape, presenter.view.window?.windowScene != nil,
			!SceneGeometry.interfaceOrientation(for: presenter.view).isLandscape
		else {
			presenter.present(vc, animated: true) {
				promise.resolve()
			}
			return
		}

		// ~1.5s at 30Hz before giving up and presenting anyway (the VC's own
		// landscape mask then rotates as part of the presentation, as before).
		var attemptsLeft = 45
		func poll() {
			if SceneGeometry.interfaceOrientation(for: presenter.view).isLandscape || attemptsLeft <= 0 {
				// interfaceOrientation flips at the START of the rotation
				// animation — the beat lets the animation land first.
				DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
					// The session can die during the wait (load error, app
					// reload) — presenting then would put a zombie player over
					// a shut-down engine.
					guard let self, !self.isDismissing, self.viewController === vc else {
						promise.resolve()
						return
					}
					presenter.present(vc, animated: true) {
						promise.resolve()
					}
				}
			} else {
				attemptsLeft -= 1
				DispatchQueue.main.asyncAfter(deadline: .now() + 1.0 / 30.0) {
					poll()
				}
			}
		}
		poll()
		#endif
	}

	/// In-place stream swap while presented: track/bitrate re-negotiation and
	/// episode changes. The renderer replaces the current file on the live mpv
	/// handle — no destroy/restart dance is needed on this path.
	func load(config: PlayerPresentConfigRecord) {
		viewModel.prepareForReload()
		// Before apply(), which brings the controls up over the last picture of the film before.
		rendering?.willLoadVideo()
		viewModel.apply(config: config)
		#if os(iOS) && !targetEnvironment(macCatalyst)
		// A stream that brings the Cast button needs its sheet: a player presented with a downloaded file had none.
		if viewModel.capabilities.cast && viewModel.onOutputSheetRequested == nil { followCast() }
		#endif
		startStream(config: config, force: true)
	}

	private func startStream(config: PlayerPresentConfigRecord, force: Bool = false) {
		guard let loadConfig = config.stream.toVideoLoadConfig() else { return }
		engine.loadVideo(config: loadConfig, force: force)
		rendering?.setPictureInPictureAutoStartEnabled(config.ui.allowPip)
		engine.setSkipIntervals(forward: viewModel.seekForwardSec, backward: viewModel.seekBackwardSec)
		// Written on every swap, not only on a change: mpv's speed property
		// persists on the handle across loadfile, so an in-place swap from a 2×
		// stream to a 1× config must write 1.0 or the old speed carries over.
		// An engine that cannot change speed is left alone; mpv always can. A
		// group and a channel play at 1× (apply() above set both flags); the
		// saved speed stays the viewer's for everything else.
		if viewModel.capabilities.speed {
			let speed = viewModel.canChangeSpeed ? config.ui.initialPlaybackSpeed : 1.0
			engine.setSpeed(speed: speed)
			viewModel.speed = speed
		}
		// Same persistence rule as speed: sync offsets and gain survive on
		// the mpv handle across loadfile, so write the view model's current
		// values on every swap (apply() resets them when the item changes).
		rendering?.setSubtitleDelay(viewModel.subtitleDelay)
		engine.setAudioDelay(viewModel.audioDelay)
		engine.setVolumeBoost(viewModel.volumeBoostPercent)
		engine.setDialogueBoost(viewModel.dialogueBoostEnabled)
		engine.setMonoDownmix(viewModel.monoAudioEnabled)
		if let style = config.subtitleStyle {
			applySubtitleStyle(style)
		}
		// Zoom survives in-place swaps (layer gravity), but the subtitle
		// position compensation depends on the NEW video's aspect ratio.
		viewModel.applyZoomState()
		if let metadata = config.metadata {
			applyNowPlayingMetadata(metadata)
		}
	}

	func setSubtitleAssOverride(_ mode: String) {
		rendering?.setSubtitleAssOverride(mode)
	}

	private func applySubtitleStyle(_ style: SubtitleStyleRecord) {
		guard let rendering else { return }
		if let marginY = style.marginY { rendering.setSubtitleMarginY(marginY) }
		if let alignX = style.alignX { rendering.setSubtitleAlignX(alignX) }
		if let alignY = style.alignY { rendering.setSubtitleAlignY(alignY) }

		var appearance: [String: Any] = [:]
		if let color = style.color { appearance["color"] = color }
		if let font = style.font { appearance["font"] = font }
		if let background = style.background { appearance["background"] = background }
		if let padding = style.backgroundPadding { appearance["backgroundPadding"] = padding }
		if !appearance.isEmpty { rendering.setSubtitleStyle(config: appearance) }

		if let assOverride = style.assOverride { rendering.setSubtitleAssOverride(assOverride) }
	}

	func applyNowPlayingMetadata(_ metadata: MetadataRecord) {
		var dict: [String: String] = [:]
		if let title = metadata.title { dict["title"] = title }
		if let subtitle = metadata.subtitle { dict["artist"] = subtitle }
		if let artworkUri = metadata.artworkUri { dict["artworkUri"] = artworkUri }
		if !dict.isEmpty {
			engine.setNowPlayingMetadata(dict, artworkHeaders: metadata.artworkHeaders)
		}
	}

	private func resolvePresenter() -> UIViewController? {
		resolvePlayerPresenter(from: presenterProvider())
	}

	// MARK: - Picture in picture

	#if os(iOS)
	/// The screen closes when the window opens over the app, which gives the page it covered back, and the same screen
	/// returns with the video. The session, its engine and its view model live on meanwhile.
	private func followPictureInPicture() {
		// The player's button: the screen goes as AVKit starts, so the page shows instead of iOS's grey message.
		viewModel.onPictureInPictureWillStart = { [weak self] isRequested in
			guard let self else { return }
			if self.pipScreen.windowWillOpen(
				isRequested: isRequested, appIsActive: UIApplication.shared.applicationState == .active
			) {
				self.takeScreenAway()
			}
			// A silent automatic start can also keep SyncPlay waiting in the background.
			let start = self.pipScreen.start
			DispatchQueue.main.asyncAfter(deadline: .now() + PlayerConstants.pipWindowOpenTimeout) { [weak self] in
				guard let self, !self.isDismissing, self.pipScreen.windowFailedToOpen(start: start) else { return }
				self.rendering?.expirePictureInPictureStart()
				let suspended = UIApplication.shared.applicationState == .background
					&& self.viewModel.syncPlayDidEnterBackground()
				if self.pipScreen.isAway { self.bringScreenBack(suspended: suspended) }
			}
		}
		viewModel.onPictureInPictureChanged = { [weak self] isActive, isRestore, suspended in
			guard let self else { return }
			if isActive {
				if self.pipScreen.windowOpened(appIsActive: UIApplication.shared.applicationState == .active) {
					self.takeScreenAway()
				}
			} else if self.pipScreen.windowClosed(isRestore: isRestore) {
				// Once the engine is done with the stop it is reporting.
				DispatchQueue.main.async { [weak self] in
					// A closeButton dismissal would mark a suspended member as away.
					self?.dismiss(reason: suspended ? .programmatic : .closeButton)
				}
			} else if self.pipScreen.windowFailedToOpen(), self.pipScreen.isAway {
				self.bringScreenBack(suspended: suspended)
			}
		}
		viewModel.onScreenNeeded = { [weak self] completion in
			guard let self else { return completion(false) }
			self.showScreenAgain(completion: completion)
		}
	}

	private func takeScreenAway() {
		guard let presenter = viewController?.presentingViewController else { return }
		// Told first, as for a player that closes: JS frees the orientation while this screen still holds its own.
		emit("onPlayerScreenChange", ["isShown": false])
		presenter.dismiss(animated: true) {
			// iOS does not read the page's orientations again on its own (see dismiss()).
			presenter.setNeedsUpdateOfSupportedInterfaceOrientations()
		}
	}

	/// The window did not open: the screen comes back over the page, the session playing on from where it was. A
	/// screen the page keeps refusing would leave a sound nothing on screen can stop, so the player closes then.
	private func bringScreenBack(suspended: Bool) {
		Logger.shared.log("PiP: the window did not open, the player's screen comes back", type: "Warn")
		showScreenAgain { [weak self] isThere in
			if !isThere { self?.dismiss(reason: suspended ? .programmatic : .closeButton) }
		}
	}

	/// Without animation, as Apple asks: AVKit brings the video back into place itself.
	private func showScreenAgain(
		attemptsLeft: Int = PlayerConstants.pipScreenReturnTries,
		completion: @escaping (Bool) -> Void
	) {
		guard !isDismissing, let vc = viewController else { return completion(false) }
		guard pipScreen.isAway else { return completion(true) }
		if !isScreenUp, let presenter = stillPresenter() {
			presenter.present(vc, animated: false) { completion(true) }
		}
		if isScreenUp {
			pipScreen.cameBack()
			emit("onPlayerScreenChange", ["isShown": true])
			return
		}
		guard attemptsLeft > 1 else {
			Logger.shared.log("PiP: the player's screen could not come back", type: "Error")
			return completion(false)
		}
		DispatchQueue.main.asyncAfter(deadline: .now() + PlayerConstants.pipScreenReturnRetryDelay) { [weak self] in
			guard let self else { return completion(false) }
			self.showScreenAgain(attemptsLeft: attemptsLeft - 1, completion: completion)
		}
	}

	/// False while it still fades out for the window.
	private var isScreenUp: Bool {
		guard let vc = viewController else { return false }
		return vc.presentingViewController != nil && !vc.isBeingDismissed
	}

	/// The page, once nothing moves on it. While it opens or closes something of its own, an alert say, UIKit puts a
	/// presentation off without a word, and asked again it throws.
	private func stillPresenter() -> UIViewController? {
		guard let presenter = resolvePresenter(), !presenter.isBeingPresented,
			presenter.presentedViewController == nil, presenter.transitionCoordinator == nil
		else { return nil }
		return presenter
	}

	/// A Play on a page wants the player. In the background the window stays: the return to the app brings the player
	/// back.
	func showPlayer() {
		guard pipScreen.isAway, UIApplication.shared.applicationState == .active else { return }
		rendering?.bringPlayerBackFromPictureInPicture()
	}
	#endif

	// MARK: - Teardown

	/// Every dismissal path (close button, programmatic dismiss(), EOF
	/// auto-close, fatal error) funnels through here. Ordering matters:
	/// 1. stop UI timers, 2. disarm/stop PiP, 3. emit onDismiss from a
	/// coherent position snapshot BEFORE engine teardown so JS reports the
	/// final progress correctly, 4. dismiss the VC, 5. shut the engine down
	/// in the completion so the last frame stays up during the fade.
	func dismiss(reason: PlayerDismissReason, completion: (() -> Void)? = nil) {
		guard !isDismissing else {
			completion?()
			return
		}
		isDismissing = true

		viewModel.willTeardown()
		#if os(iOS) && !targetEnvironment(macCatalyst)
		// The player's dismissal takes the sheet it opened down too, without telling the sheet.
		OutputPickerPresenter.shared.releasePlayerSheet()
		#endif
		rendering?.setPictureInPictureAutoStartEnabled(false)
		if rendering?.isPictureInPictureActive() == true {
			rendering?.stopPictureInPicture()
		}

		let duration = engine.getDuration()
		// Read the position off the view model, not the engine: the engine's
		// cache starts at 0 and only fills on mpv's first time-pos callback, so
		// an exit before that reports 0 and loses the resume point — the
		// reported bug. `position` is seeded with the stream's start position,
		// written by every authoritative tick and synchronously by every seek,
		// and never by the display link or a scrub, so it is exactly what the
		// last onProgress carried, or the target of a seek made since. Android
		// reads its authoritativePosition the same way.
		emit("onDismiss", [
			"positionSec": viewModel.position,
			"durationSec": duration,
			"reason": reason.rawValue,
		])

		let finish = { [weak self] in
			guard let self else { return }
			// shutdown() performs mpv_terminate_destroy on a background queue
			// (renderer.stop()) and hands the audio session back — never
			// reorder this to before the VC dismissal completes.
			self.engine.shutdown()
			self.viewController = nil
			self.onTornDown()
			completion?()
		}

		#if os(iOS) && !targetEnvironment(macCatalyst)
		// Not left to the view's disappearance: a sheet over the player is
		// dismissed with it, and the last frame fades out on the device.
		viewController?.releaseExternalDisplay()
		#endif
		#if os(iOS)
		// The screen is closing for picture in picture already, and UIKit drops a dismissal asked for meanwhile.
		if let vc = viewController, vc.isBeingDismissed, let transition = vc.transitionCoordinator {
			transition.animate(alongsideTransition: nil) { _ in finish() }
			return
		}
		#endif
		if let vc = viewController, let presenter = vc.presentingViewController {
			presenter.dismiss(animated: true) {
				// The landscape lock died with the VC, but iOS never re-reads
				// the hierarchy's supported orientations on its own after a
				// dismissal — the JS-side expo-screen-orientation unlock runs
				// on onDismiss, while this VC is still up, so its
				// re-evaluation resolves against our landscape mask. Without
				// this the app stays stuck in landscape until some navigation
				// forces a re-evaluation.
				#if os(iOS)
				presenter.setNeedsUpdateOfSupportedInterfaceOrientations()
				#endif
				finish()
			}
		} else {
			finish()
		}
	}

	/// Synchronous teardown for module destruction (app reload). No events —
	/// the JS side is going away with us.
	func teardownImmediately() {
		guard !isDismissing else { return }
		isDismissing = true
		viewModel.willTeardown()
		#if os(iOS) && !targetEnvironment(macCatalyst)
		OutputPickerPresenter.shared.releasePlayerSheet()
		viewController?.releaseExternalDisplay()
		#endif
		let presenter = viewController?.presentingViewController
		presenter?.dismiss(animated: false)
		#if os(iOS)
		presenter?.setNeedsUpdateOfSupportedInterfaceOrientations()
		#endif
		engine.shutdown()
		viewController = nil
	}
}
