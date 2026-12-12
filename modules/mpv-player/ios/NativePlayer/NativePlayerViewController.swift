import Combine
import ExpoModulesCore
import SwiftUI
import UIKit
#if os(tvOS)
import AVKit
import CoreMedia
#endif

/// Full-screen presented player: hosts the engine's display layer and a
/// SwiftUI controls overlay. On iOS that overlay is a single child
/// UIHostingController and the VC owns orientation, status bar, home
/// indicator and keep-awake for the duration of playback. On tvOS the VC
/// owns the Siri Remote press handling AND the focus orchestration: the
/// overlay is split into stacked layer hosts (chrome, status, shelf,
/// subtitle search, still watching, error) and TVFocusCoordinator decides
/// which single layer the focus engine may see at any moment — SwiftUI
/// handles focus WITHIN a layer, UIKit decides between layers.
final class NativePlayerViewController: UIViewController {
	private let engine: ChromeEngine
	/// The screen of a local engine; nil for one without, which shows no video layer.
	private var rendering: RenderingEngine? { engine as? RenderingEngine }
	private let viewModel: PlayerViewModel
	#if os(iOS)
	/// Starts from the config's lock and changes when the user taps Rotate.
	private var orientationMask: UIInterfaceOrientationMask
	#endif

	private let videoContainerView = UIView()
	#if os(tvOS)
	/// UIKit-side focus orchestration between the stacked layer hosts —
	/// see TVFocusCoordinator for the sequencing contract.
	private let focusCoordinator = TVFocusCoordinator()
	#else
	private var hostingController: UIHostingController<PlayerControlsRootView>?
	#endif
	private var cancellables: Set<AnyCancellable> = []
	private var isViewVisible = false
	#if os(iOS) && !targetEnvironment(macCatalyst)
	/// The iOS 27 scene accessory for the external display, a
	/// `UISceneAccessoryRegistration`. Untyped because a stored property cannot
	/// carry an availability check. Held for the player's lifetime: the
	/// registration lapses without a strong reference.
	private var externalDisplayRegistration: AnyObject?
	#endif
	#if os(tvOS)
	/// Whether the current pan gesture is driving the scrub (a pan that
	/// merely revealed hidden chrome must not).
	private var panIsScrubbing = false
	/// All transport recognizers — disabled while the options panel is open
	/// so SwiftUI focus owns the remote (a recognizer that fires on .select
	/// would otherwise eat the press before the focused Button gets it).
	private var remoteRecognizers: [UIGestureRecognizer] = []
	#endif

	init(engine: ChromeEngine, viewModel: PlayerViewModel, lockLandscape: Bool) {
		self.engine = engine
		self.viewModel = viewModel
		#if os(iOS)
		self.orientationMask = lockLandscape ? .landscape : .allButUpsideDown
		#endif
		super.init(nibName: nil, bundle: nil)
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) {
		fatalError("init(coder:) is not supported")
	}

	// MARK: - System chrome (iOS only — tvOS has no status bar / orientation)

	#if os(iOS)
	// Presenting a full-screen modal that only supports landscape makes UIKit
	// rotate automatically. The JS coordinator additionally locks orientation
	// via expo-screen-orientation BEFORE presenting (same as the JS player's
	// useOrientation) — expo-screen-orientation implements
	// application(_:supportedInterfaceOrientationsForWindow:), and presenting
	// a landscape-only VC while the window mask is portrait-only would crash
	// with UIApplicationInvalidInterfaceOrientation.
	override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
		orientationMask
	}

	/// The in-player rotate button: flip between landscape and portrait and
	/// lock there. iOS has no "unlock and rotate once", so the button always
	/// forces the opposite orientation and the lock follows it.
	private func rotateInterface() {
		guard let scene = view.window?.windowScene else { return }
		let toPortrait = SceneGeometry.interfaceOrientation(for: view).isLandscape
		orientationMask = toPortrait ? .portrait : .landscape
		setNeedsUpdateOfSupportedInterfaceOrientations()
		scene.requestGeometryUpdate(
			.iOS(interfaceOrientations: orientationMask)
		)
		// When the landscape-on-open setting is active, JS holds a WINDOW-level
		// landscape mask via expo-screen-orientation that outvotes the
		// geometry request above — the coordinator must re-lock to match.
		viewModel.emit?("onOrientationChangeRequested", [
			"orientation": toPortrait ? "portrait" : "landscape",
		])
	}

	override var prefersStatusBarHidden: Bool {
		!viewModel.controlsVisible
	}

	override var preferredStatusBarStyle: UIStatusBarStyle {
		.lightContent
	}

	override var prefersHomeIndicatorAutoHidden: Bool {
		!viewModel.controlsVisible
	}
	#endif

	// MARK: - Lifecycle

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = .black

		#if os(iOS)
		viewModel.onRotateRequested = { [weak self] in
			self?.rotateInterface()
		}
		#endif

		videoContainerView.backgroundColor = .black
		videoContainerView.clipsToBounds = true
		view.addSubview(videoContainerView)

		if let rendering {
			rendering.displayLayer.frame = view.bounds
			videoContainerView.layer.addSublayer(rendering.displayLayer)
		}
		#if os(iOS) && !targetEnvironment(macCatalyst)
		setUpExternalDisplay()
		#endif

		#if os(tvOS)
		// The TV chrome is tvOS 26+ by design (native glass menus etc.) —
		// the JS chooser never routes older boxes here, so pre-26 gets a
		// bare spinner-less surface as a defensive fallback only.
		//
		// One hosting controller per layer, stacked back-to-front. The zones
		// (.chrome/.shelf/...) are the focusable layers; the coordinator
		// enables exactly one of their host views at a time, which is the
		// UIKit-level containment that used to be per-view .disabled()
		// bookkeeping. `zone: nil` layers are display-only and never join
		// the focus system.
		if #available(tvOS 26.0, *) {
			addOverlayLayer(
				AnyView(
					TVChromeLayerView(viewModel: viewModel, focusCoordinator: focusCoordinator)),
				zone: .chrome)
			addOverlayLayer(AnyView(TVStatusLayerView(viewModel: viewModel)), zone: nil)
			addOverlayLayer(
				AnyView(
					TVShelfLayerView(viewModel: viewModel, focusCoordinator: focusCoordinator)),
				zone: .shelf)
			addOverlayLayer(
				AnyView(
					TVSubtitleSearchLayerView(
						viewModel: viewModel, focusCoordinator: focusCoordinator)),
				zone: .subtitleSearch)
			addOverlayLayer(
				AnyView(
					TVSyncPlayLayerView(viewModel: viewModel, focusCoordinator: focusCoordinator)),
				zone: .syncPlay)
			addOverlayLayer(
				AnyView(
					TVStillWatchingLayerView(
						viewModel: viewModel, focusCoordinator: focusCoordinator)),
				zone: .stillWatching)
			addOverlayLayer(AnyView(TVErrorLayerView(viewModel: viewModel)), zone: nil)
		} else {
			addOverlayLayer(AnyView(EmptyView()), zone: nil)
		}
		#else
		let hosting = UIHostingController(rootView: PlayerControlsRootView(viewModel: viewModel))
		hosting.view.backgroundColor = .clear
		addChild(hosting)
		hosting.view.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(hosting.view)
		NSLayoutConstraint.activate([
			hosting.view.topAnchor.constraint(equalTo: view.topAnchor),
			hosting.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
			hosting.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
			hosting.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
		])
		hosting.didMove(toParent: self)
		hostingController = hosting
		#endif

		#if os(iOS)
		viewModel.$controlsVisible
			.removeDuplicates()
			.receive(on: DispatchQueue.main)
			.sink { [weak self] visible in
				guard let self else { return }
				// Deprecated, and knowingly so: RN's required
				// UIViewControllerBasedStatusBarAppearance=false disables
				// prefersStatusBarHidden app-wide, so the app-level setter is
				// the only working control — the same call RN's own StatusBar
				// module makes. (iPhone landscape masks the whole issue: no
				// status bar there ever.)
				UIApplication.shared.setStatusBarHidden(!visible, with: .fade)
				UIView.animate(withDuration: 0.2) {
					self.setNeedsStatusBarAppearanceUpdate()
					self.setNeedsUpdateOfHomeIndicatorAutoHidden()
				}
			}
			.store(in: &cancellables)
		#endif

		// Keep-awake follows playback: paused video releases the idle timer so
		// the screen can sleep (mirror of the JS player's deactivateKeepAwake
		// on pause).
		viewModel.$isPlaying
			.removeDuplicates()
			.receive(on: DispatchQueue.main)
			.sink { [weak self] isPlaying in
				guard let self, self.isViewVisible else { return }
				UIApplication.shared.isIdleTimerDisabled = isPlaying
			}
			.store(in: &cancellables)

		#if os(iOS)
		// A hidden MPVolumeView in the hierarchy suppresses the system volume
		// HUD; the player draws its own slider instead. Skipped when the
		// slider is hidden by settings so the system HUD behaves normally.
		if viewModel.showVolumeSlider {
			view.addSubview(viewModel.volumeController.volumeView)
		}
		// Pinch to zoom-to-fill. UIKit-level (not a SwiftUI gesture) so the
		// two-finger pinch can be observed without entering the SwiftUI gesture
		// arena, where it would fight the surface drag for the same touches.
		// The recognizer is always attached — enable/lock state is re-checked
		// per pinch in the view model, so config swaps need no re-wiring.
		let pinch = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
		pinch.cancelsTouchesInView = false
		// Without a delegate, whichever gesture begins first excludes the other
		// for the whole touch sequence — the overlay's 12pt surface drag usually
		// wins (first finger moves before the second lands) and the pinch is
		// silently starved. Simultaneous recognition lets the pinch always fire;
		// the overlay stands down via isPinching once it does.
		pinch.delegate = self
		view.addGestureRecognizer(pinch)
		#endif

		#if os(tvOS)
		setupRemotePressRecognizers()
		// Zoom toggles re-run layout — the layer frame carries the fill.
		viewModel.$isZoomedToFill
			.removeDuplicates()
			.receive(on: DispatchQueue.main)
			.sink { [weak self] _ in
				self?.view.setNeedsLayout()
				self?.view.layoutIfNeeded()
			}
			.store(in: &cancellables)
		// HDR: the old TV player requests matching display criteria from the
		// window's AVDisplayManager — without this, HDR plays as SDR.
		viewModel.onHDRModeDetected = { [weak self] mode, fps in
			self?.applyDisplayCriteria(for: mode, fps: Float(fps))
		}
		#endif
	}

	// MARK: - tvOS layer hosting & focus orchestration

	#if os(tvOS)
	/// Adds one full-screen SwiftUI layer as a child hosting controller.
	/// Layers stack in call order (later = on top). A `zone` registers the
	/// layer with the focus coordinator, which enables its host view only
	/// while that zone is active; `zone: nil` layers are display-only and
	/// never join the focus system.
	private func addOverlayLayer(_ root: AnyView, zone: TVFocusZone?) {
		let hosting = UIHostingController(rootView: root)
		hosting.view.backgroundColor = .clear
		hosting.view.isUserInteractionEnabled = false
		addChild(hosting)
		hosting.view.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(hosting.view)
		NSLayoutConstraint.activate([
			hosting.view.topAnchor.constraint(equalTo: view.topAnchor),
			hosting.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
			hosting.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
			hosting.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
		])
		hosting.didMove(toParent: self)
		if let zone {
			focusCoordinator.register(hosting.view, for: zone)
		}
	}

	/// System-driven focus updates (initial assignment when the window
	/// attaches, restore after a UIAlertController dismisses) resolve into
	/// whatever layer the coordinator has active.
	override var preferredFocusEnvironments: [UIFocusEnvironment] {
		let environments = focusCoordinator.preferredEnvironments
		return environments.isEmpty ? super.preferredFocusEnvironments : environments
	}
	#endif

	#if os(iOS)
	@objc private func handlePinch(_ recognizer: UIPinchGestureRecognizer) {
		switch recognizer.state {
		case .began:
			viewModel.pinchBegan()
		case .changed:
			viewModel.pinchChanged(scale: Double(recognizer.scale))
		case .ended, .cancelled, .failed:
			viewModel.pinchEnded()
		default:
			break
		}
	}
	#endif

	override func viewDidLayoutSubviews() {
		super.viewDidLayoutSubviews()
		layoutVideo()
	}

	/// The video fills the physical screen it is on (NOT the safe area): this
	/// view's, or the external display's window. The SwiftUI overlay reads safe
	/// areas itself so controls avoid the notch/home indicator while scrims
	/// extend under them. The scale and the subtitle geometry follow the screen
	/// too, so subtitles keep their size on a display of another resolution.
	private func layoutVideo() {
		guard let host = videoContainerView.superview else { return }
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		videoContainerView.frame = host.bounds
		if let rendering {
			rendering.displayLayer.frame = zoomAwareLayerFrame()
			rendering.displayLayer.contentsScale = SceneGeometry.displayScale(for: videoContainerView)
			rendering.syncSubtitleLayerFrame()
		}
		CATransaction.commit()
		viewModel.applySubtitleScale()
	}

	/// tvOS zoom-to-fill: AVSampleBufferDisplayLayer.videoGravity has a
	/// history of silently not applying (and mpv's VO owns the layer), so
	/// fill is implemented by sizing the layer to the aspect-fill rect —
	/// the clipping container crops the overflow. The layer's aspect then
	/// matches the video's, making gravity irrelevant. iOS keeps the
	/// gravity-based fill (proven, and PiP depends on the layer geometry).
	private func zoomAwareLayerFrame() -> CGRect {
		let bounds = videoContainerView.bounds
		#if os(tvOS)
		guard viewModel.isZoomedToFill, bounds.width > 0, bounds.height > 0 else {
			return bounds
		}
		let videoAR =
			CGFloat(viewModel.videoWidth ?? 1920)
			/ CGFloat(max(viewModel.videoHeight ?? 1080, 1))
		let screenAR = bounds.width / bounds.height
		let size: CGSize =
			videoAR > screenAR
			? CGSize(width: bounds.height * videoAR, height: bounds.height)
			: CGSize(width: bounds.width, height: bounds.width / videoAR)
		return CGRect(
			x: (bounds.width - size.width) / 2,
			y: (bounds.height - size.height) / 2,
			width: size.width,
			height: size.height
		)
		#else
		return bounds
		#endif
	}

	override func viewDidAppear(_ animated: Bool) {
		super.viewDidAppear(animated)
		isViewVisible = true
		rendering?.setPictureInPictureHostVisible(true)
		UIApplication.shared.isIdleTimerDisabled = viewModel.isPlaying
		#if os(iOS)
		becomeFirstResponder()
		UIApplication.shared.setStatusBarHidden(!viewModel.controlsVisible, with: .none)
		#endif
		#if os(tvOS)
		// The initial zone activation ran at viewDidLoad time, before the
		// view joined a window — no focus system existed and the kick was
		// dropped. Re-assert now that focus updates can resolve.
		focusCoordinator.refresh()
		#endif
	}

	#if os(iOS)
	// MARK: - Hardware keyboard

	// Key commands and key presses only reach this controller while it is in
	// the responder chain, so it claims first responder once on screen.
	override var canBecomeFirstResponder: Bool { true }

	/// The presses pressesBegan kept. UIKit sends the later phases of a press
	/// to the responder that got it, and one that keeps a press from super has
	/// to keep its end and cancel too.
	private var handledPresses = Set<UIPress>()

	override var keyCommands: [UIKeyCommand]? {
		// The arrows are key commands, which repeat, so a held arrow keeps
		// seeking. The space bar is a press: a held one toggles once. A command
		// with priority swallows the arrow before the focus system sees it, so the
		// commands are only there while nothing else on screen wants the arrows.
		guard PlayerKeyboardPolicy.registersArrowCommands(in: keyboardState) else { return [] }
		let commands = [
			UIKeyCommand(input: UIKeyCommand.inputLeftArrow, modifierFlags: [], action: #selector(handleLeftArrowCommand)),
			UIKeyCommand(input: UIKeyCommand.inputRightArrow, modifierFlags: [], action: #selector(handleRightArrowCommand)),
		]
		for command in commands {
			command.wantsPriorityOverSystemBehavior = true
			// The physical key, as the press path reads it: a mirrored command
			// would swap the arrows in a right-to-left interface.
			command.allowsAutomaticMirroring = false
		}
		return commands
	}

	override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
		var forwarded = Set<UIPress>()
		for press in presses {
			if let action = pressAction(for: press) {
				handledPresses.insert(press)
				perform(action)
			} else {
				forwarded.insert(press)
			}
		}
		// Anything not ours goes up the chain, space included while an overlay
		// is up, so it can still activate the focused button there.
		if !forwarded.isEmpty { super.pressesBegan(forwarded, with: event) }
	}

	override func pressesChanged(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
		let forwarded = presses.subtracting(handledPresses)
		if !forwarded.isEmpty { super.pressesChanged(forwarded, with: event) }
	}

	override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
		let forwarded = releaseHandledPresses(presses)
		if !forwarded.isEmpty { super.pressesEnded(forwarded, with: event) }
	}

	override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
		let forwarded = releaseHandledPresses(presses)
		if !forwarded.isEmpty { super.pressesCancelled(forwarded, with: event) }
	}

	/// Forgets the handled presses among these, which are over, and returns
	/// the others for super.
	private func releaseHandledPresses(_ presses: Set<UIPress>) -> Set<UIPress> {
		let forwarded = presses.subtracting(handledPresses)
		handledPresses.subtract(presses)
		return forwarded
	}

	/// The prompts, the sheets, the error overlay and the lock mode own the
	/// input, same as the touch controls. Without the sheets here, the arrows
	/// seek while the search sheet is up.
	private var keyboardState: PlayerKeyboardState {
		PlayerKeyboardState(
			overlayOwnsInput: viewModel.showStillWatching || viewModel.showEpisodeList
				|| viewModel.showSubtitleSearch || viewModel.showSyncPlayQueue
				|| viewModel.controlsLocked || viewModel.errorMessage != nil,
			subtitleScaleShown: viewModel.showSubtitleScaleControl,
			isScrubbing: viewModel.isScrubbing,
			canSeek: viewModel.isReadyToSeek && viewModel.duration > 0,
			syncPlayActive: viewModel.isSyncPlayActive
		)
	}

	private func pressAction(for press: UIPress) -> PlayerKeyAction? {
		guard let key = press.key else { return nil }
		let playerKey: PlayerKey
		switch key.keyCode {
		case .keyboardSpacebar: playerKey = .space
		case .keyboardLeftArrow: playerKey = .leftArrow
		case .keyboardRightArrow: playerKey = .rightArrow
		default: return nil
		}
		// Not .numericPad: most keyboards report it on the arrows.
		let modified = !key.modifierFlags.isDisjoint(with: [.shift, .control, .alternate, .command])
		return PlayerKeyboardPolicy.pressAction(for: playerKey, modified: modified, in: keyboardState)
	}

	@objc private func handleLeftArrowCommand() {
		if let action = PlayerKeyboardPolicy.commandAction(for: .leftArrow, in: keyboardState) {
			perform(action)
		}
	}

	@objc private func handleRightArrowCommand() {
		if let action = PlayerKeyboardPolicy.commandAction(for: .rightArrow, in: keyboardState) {
			perform(action)
		}
	}

	private func perform(_ action: PlayerKeyAction) {
		// As a touch does: a key shows hidden controls, and only keeps shown
		// ones up, so each repeat of a held arrow does not show them again.
		if viewModel.controlsVisible {
			viewModel.scheduleAutoHide()
		} else {
			viewModel.showControls()
		}
		switch action {
		case .togglePlayPause: viewModel.togglePlayPause()
		case .seekBackward: viewModel.seekBackward()
		case .seekForward: viewModel.seekForward()
		}
	}
	#endif

	override func viewWillDisappear(_ animated: Bool) {
		super.viewWillDisappear(animated)
		isViewVisible = false
		#if os(iOS) && !targetEnvironment(macCatalyst)
		// The last frame fades out with the player on the device, and the
		// display goes back to mirroring.
		if isBeingDismissed { releaseExternalDisplay() }
		#endif
		rendering?.setPictureInPictureHostVisible(false)
		UIApplication.shared.isIdleTimerDisabled = false
		#if os(iOS)
		// Hand the bar back visible — the app-level state persists past this
		// VC, and the RN screens underneath expect the bar shown.
		UIApplication.shared.setStatusBarHidden(false, with: .fade)
		#endif
		#if os(tvOS)
		resetDisplayCriteria()
		#endif
	}

	// MARK: - tvOS remote input

	#if os(tvOS)
	/// VC-level press recognizers own the transport gestures whenever no
	/// focusable layer is up (zone .none); the zone sink below hands the
	/// remote to SwiftUI focus otherwise. Consuming Menu here is mandatory:
	/// an unhandled Menu press on a presented full-screen VC would suspend
	/// the app instead of closing the player.
	private func setupRemotePressRecognizers() {
		// Menu stays enabled even while the options panel owns the remote:
		// if focus ever fails to land inside the panel, an unhandled Menu
		// press would suspend the app instead of closing the panel. The
		// handler is panel-aware; the panel's onExitCommand is the backup.
		addPressRecognizer(
			for: .menu, action: #selector(handleMenuPress), disabledWhilePanelOpen: false)
		// Play/Pause stays live even in focus mode: pause must work while
		// the chrome is up without hunting for the focused pause button.
		addPressRecognizer(
			for: .playPause, action: #selector(handlePlayPausePress),
			disabledWhilePanelOpen: false)
		addPressRecognizer(for: .select, action: #selector(handleSelectPress))
		addPressRecognizer(for: .leftArrow, action: #selector(handleLeftPress))
		addPressRecognizer(for: .rightArrow, action: #selector(handleRightPress))
		addPressRecognizer(for: .downArrow, action: #selector(showControlsForEdgePress))
		addPressRecognizer(for: .upArrow, action: #selector(showControlsForEdgePress))

		let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
		view.addGestureRecognizer(pan)
		remoteRecognizers.append(pan)

		// Zone routing: whenever any focusable layer is up, SwiftUI focus
		// owns the remote and the transport recognizers go quiet (a
		// recognizer firing on .select would eat the press before the
		// focused Button gets it). Scrubbing keeps them live — the bar shows
		// without focusable content in that state. The native Menu popups
		// present in their own window, so they never see these recognizers
		// at all. The coordinator flips host focusability and points the
		// focus engine at the active layer AFTER SwiftUI commits — see
		// TVFocusCoordinator for why that ordering is the whole ballgame.
		Publishers.CombineLatest4(
			viewModel.$controlsVisible, viewModel.$isScrubbing,
			viewModel.$showEpisodeList, viewModel.$showStillWatching
		)
		.combineLatest(viewModel.$showSubtitleSearch, viewModel.$showSyncPlayQueue)
		.map { state, subtitleSearch, syncPlayQueue -> TVFocusZone in
			let (visible, scrubbing, shelf, stillWatching) = state
			// Top-most focusable layer wins — mirror of the hosts' z-order.
			if stillWatching { return .stillWatching }
			if syncPlayQueue { return .syncPlay }
			if subtitleSearch { return .subtitleSearch }
			if shelf { return .shelf }
			if visible && !scrubbing { return .chrome }
			return .none
		}
		.removeDuplicates()
		.receive(on: DispatchQueue.main)
		.sink { [weak self] zone in
			guard let self else { return }
			for recognizer in self.remoteRecognizers {
				recognizer.isEnabled = zone == TVFocusZone.none
			}
			self.focusCoordinator.activate(zone)
		}
		.store(in: &cancellables)
	}

	private func addPressRecognizer(
		for pressType: UIPress.PressType, action: Selector,
		disabledWhilePanelOpen: Bool = true
	) {
		let recognizer = UITapGestureRecognizer(target: self, action: action)
		recognizer.allowedPressTypes = [NSNumber(value: pressType.rawValue)]
		view.addGestureRecognizer(recognizer)
		if disabledWhilePanelOpen {
			remoteRecognizers.append(recognizer)
		}
	}

	@objc private func handleMenuPress() {
		// Mirror of useRemoteControl's useTVBackPress flow, extended for the
		// scrub state (open native Menu popups consume Menu in their own
		// window before this recognizer ever sees it): an armed scrub is
		// abandoned first, visible chrome is hidden next; only a Menu press
		// from the bare-video state asks to leave playback.
		if viewModel.showSyncPlayQueue {
			viewModel.closeSyncPlayQueue()
		} else if viewModel.showSubtitleSearch {
			viewModel.closeSubtitleSearch()
		} else if viewModel.showEpisodeList {
			viewModel.showEpisodeList = false
		} else if viewModel.isScrubbing {
			viewModel.cancelScrub()
		} else if viewModel.controlsVisible {
			viewModel.toggleControls()
		} else if viewModel.countdownRemaining != nil {
			// Below the chrome/scrub branches: the card hides while either is
			// up, and Menu must dismiss what's on screen, not invisible state.
			viewModel.cancelCountdown()
		} else if viewModel.seekFeedbackVisible {
			viewModel.hideSeekFeedback()
		} else {
			presentExitConfirmation()
		}
	}

	@objc private func handlePlayPausePress() {
		if viewModel.isScrubbing {
			// An armed scrub outranks an active segment: a scrub armed inside
			// an intro must commit its target, not skip the intro.
			// Play/Pause on an armed scrub means "jump there and play" even
			// when playback was paused before the scrub began.
			viewModel.endScrub()
			if engine.isPaused() {
				// Shared playback resumes through the coordinator after the
				// seek request; only Jellyfin's command starts the decoder.
				engine.requestPlaying(true)
			}
		} else {
			// Never skips a segment or fires the next-episode card:
			// Play/Pause is playback only. Acting on pills/cards is Select's
			// job — pausing on the countdown card freezes its timer instead.
			viewModel.togglePlayPause()
		}
	}

	@objc private func handleSelectPress() {
		// Reachable with the chrome hidden or while any scrub is armed (the
		// idle full chrome disables this recognizer, and the bar disables
		// itself mid-scrub so this is Select's sole owner): commit an armed
		// scrub, otherwise summon the chrome.
		if viewModel.countdownRemaining != nil {
			viewModel.playNextEpisode()
		} else if viewModel.isScrubbing {
			// Same precedence as Play/Pause: commit the armed scrub even
			// while a segment is active.
			viewModel.endScrub()
		} else if viewModel.activeSegment != nil {
			viewModel.skipActiveSegment()
		} else {
			viewModel.showControls()
		}
	}

	/// Left/right clickpad-edge clicks (arrow keys in the simulator) with
	/// the chrome hidden jump by the configured skip amounts — WITHOUT
	/// summoning the chrome, which would flip the remote into focus
	/// navigation mid-jump. While a scrub is armed they nudge the target.
	@objc private func handleLeftPress() {
		if viewModel.isScrubbing {
			nudgeScrub(by: -viewModel.seekBackwardSec)
		} else if viewModel.isLive {
			showControlsForEdgePress()
		} else {
			viewModel.seekBackward()
			viewModel.flashSeekFeedback()
		}
	}

	@objc private func handleRightPress() {
		if viewModel.isScrubbing {
			nudgeScrub(by: viewModel.seekForwardSec)
		} else if viewModel.isLive {
			showControlsForEdgePress()
		} else {
			viewModel.seekForward()
			viewModel.flashSeekFeedback()
		}
	}

	/// Top/bottom clicks summon the chrome, as do skip clicks on a live stream.
	@objc private func showControlsForEdgePress() {
		guard viewModel.errorMessage == nil, !viewModel.isScrubbing else { return }
		viewModel.showControls()
	}

	// MARK: tvOS scrubbing (Apple TV convention: pan to arm a position,
	// Select/Play to commit, Menu to abandon — viewModel.beginScrub already
	// pauses, endScrub seeks and resumes)

	/// Seconds moved per pan point at rest — a slow drag gives fine control.
	private static let panBaseSecondsPerPoint: Double = 0.05
	/// Finger velocity (points/sec) at which acceleration reaches 2x base.
	private static let panAccelerationReferenceVelocity: Double = 1000
	/// Curve exponent: >1 keeps slow drags fine and rewards hard flicks.
	private static let panAccelerationPower: Double = 1.5
	/// Acceleration ceiling so a violent flick can't cross a whole film.
	private static let panMaxSecondsPerPoint: Double = 1.0

	@objc private func handlePan(_ gesture: UIPanGestureRecognizer) {
		switch gesture.state {
		case .began:
			// A predominantly-vertical swipe never scrubs — it summons the
			// chrome (focus mode) instead.
			let velocity = gesture.velocity(in: view)
			if !viewModel.isScrubbing, abs(velocity.y) > abs(velocity.x) {
				panIsScrubbing = false
				if viewModel.errorMessage == nil {
					viewModel.showControls()
				}
				return
			}
			// Horizontal pan with the chrome hidden arms a scrub.
			guard viewModel.isReadyToSeek,
				viewModel.duration > 0, viewModel.errorMessage == nil
			else {
				panIsScrubbing = false
				return
			}
			panIsScrubbing = true
			if !viewModel.isScrubbing {
				viewModel.beginScrub()
			}
			gesture.setTranslation(.zero, in: view)
		case .changed:
			guard panIsScrubbing, viewModel.duration > 0 else { return }
			// Incremental deltas scaled by finger velocity (system-player
			// feel): the same physical distance covers seconds when dragged
			// slowly and minutes when flicked.
			let dx = Double(gesture.translation(in: view).x)
			gesture.setTranslation(.zero, in: view)
			let speed = abs(Double(gesture.velocity(in: view).x))
			let boost = pow(speed / Self.panAccelerationReferenceVelocity, Self.panAccelerationPower)
			let rate = min(Self.panBaseSecondsPerPoint * (1 + boost), Self.panMaxSecondsPerPoint)
			viewModel.updateScrub(
				fraction: (viewModel.scrubPosition + dx * rate) / viewModel.duration)
		case .ended, .cancelled, .failed:
			// Lifting the finger keeps the scrub armed; consecutive pans
			// accumulate from the armed position.
			panIsScrubbing = false
		default:
			break
		}
	}

	private func nudgeScrub(by delta: Double) {
		guard viewModel.duration > 0 else { return }
		viewModel.updateScrub(
			fraction: (viewModel.scrubPosition + delta) / viewModel.duration)
	}

	/// JS-player parity: Menu with no chrome up asks before leaving playback.
	/// While the alert is presented the system routes presses to it (Menu
	/// triggers the cancel action), so our recognizers stay quiet.
	private func presentExitConfirmation() {
		guard presentedViewController == nil else { return }
		// JS parity (handleWillExit): the countdown must not swap the episode
		// underneath the exit alert. Sticky-cancel is fine — a user who was
		// asked "stop playback?" and said no is deliberately still watching.
		viewModel.cancelCountdown()

		guard viewModel.confirmExitEnabled else {
			viewModel.close()
			return
		}

		let message: String
		if let itemTitle = viewModel.metadata?.title, !itemTitle.isEmpty {
			let template = viewModel.str("stopPlayingTitle", "Stop playing \"%TITLE%\"?")
			message = template.contains("%TITLE%")
				? template.replacingOccurrences(of: "%TITLE%", with: itemTitle)
				: template
		} else {
			message = viewModel.str("stopPlayingConfirm", "Are you sure you want to stop playback?")
		}

		let alert = UIAlertController(
			title: viewModel.str("stopPlayback", "Stop playback"),
			message: message,
			preferredStyle: .alert
		)
		alert.addAction(UIAlertAction(title: viewModel.str("cancel", "Cancel"), style: .cancel))
		alert.addAction(
			UIAlertAction(title: viewModel.str("stop", "Stop"), style: .destructive) { [weak self] _ in
				self?.viewModel.close()
			})
		present(alert, animated: true)
	}

	// MARK: tvOS HDR display criteria (port of MpvPlayerView's extension —
	// createHDRFormatDescription + avDisplayManager.preferredDisplayCriteria)

	private func applyDisplayCriteria(for hdrMode: HDRMode, fps: Float) {
		guard #available(tvOS 17.0, *), let window = view.window else { return }
		let manager = window.avDisplayManager
		if hdrMode == .sdr {
			manager.preferredDisplayCriteria = nil
			return
		}
		guard let formatDescription = createHDRFormatDescription(hdrMode: hdrMode) else {
			return
		}
		manager.preferredDisplayCriteria = AVDisplayCriteria(
			refreshRate: fps,
			formatDescription: formatDescription
		)
	}

	private func resetDisplayCriteria() {
		guard #available(tvOS 17.0, *), let window = view.window else { return }
		window.avDisplayManager.preferredDisplayCriteria = nil
	}

	private func createHDRFormatDescription(hdrMode: HDRMode) -> CMFormatDescription? {
		var formatDescription: CMFormatDescription?
		var extensions: [String: Any] = [
			kCMFormatDescriptionExtension_FullRangeVideo as String: true
		]
		switch hdrMode {
		case .hdr10, .dolbyVision:
			extensions[kCMFormatDescriptionExtension_ColorPrimaries as String] =
				kCMFormatDescriptionColorPrimaries_ITU_R_2020
			extensions[kCMFormatDescriptionExtension_TransferFunction as String] =
				kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ
			extensions[kCMFormatDescriptionExtension_YCbCrMatrix as String] =
				kCMFormatDescriptionYCbCrMatrix_ITU_R_2020
		case .hlg:
			extensions[kCMFormatDescriptionExtension_ColorPrimaries as String] =
				kCMFormatDescriptionColorPrimaries_ITU_R_2020
			extensions[kCMFormatDescriptionExtension_TransferFunction as String] =
				kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG
			extensions[kCMFormatDescriptionExtension_YCbCrMatrix as String] =
				kCMFormatDescriptionYCbCrMatrix_ITU_R_2020
		case .sdr:
			return nil
		}
		let status = CMVideoFormatDescriptionCreate(
			allocator: kCFAllocatorDefault,
			codecType: kCMVideoCodecType_HEVC,
			width: 3840,
			height: 2160,
			extensions: extensions as CFDictionary,
			formatDescriptionOut: &formatDescription
		)
		return status == noErr ? formatDescription : nil
	}
	#endif
}
#if os(iOS)
// Simultaneous recognition for the pinch (see setup). iOS-only: the tvOS
// press/pan recognizers never set a delegate and must keep default
// exclusivity.
extension NativePlayerViewController: UIGestureRecognizerDelegate {
	func gestureRecognizer(
		_ gestureRecognizer: UIGestureRecognizer,
		shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
	) -> Bool {
		true
	}
}
#endif

// MARK: - External display

#if os(iOS) && !targetEnvironment(macCatalyst)
extension NativePlayerViewController: ExternalDisplayClient {
	/// The video goes to an external display while the player is up, and the
	/// device keeps the controls. Only a player that draws the video has anything
	/// to show there; a Cast engine has no layer.
	fileprivate func setUpExternalDisplay() {
		guard rendering != nil else { return }
		registerExternalDisplayAccessory()
		ExternalDisplayCoordinator.shared.attach(self)
		// Picture in picture owns the video while it is up.
		viewModel.$isPipActive
			.removeDuplicates()
			.receive(on: DispatchQueue.main)
			.sink { [weak self] active in
				guard let self else { return }
				ExternalDisplayCoordinator.shared.pictureInPictureDidChange(active, in: self)
			}
			.store(in: &cancellables)
	}

	/// Built with the iOS 27 SDK, an app gets the external display's scene only
	/// for a scene accessory registered on a view controller, and iOS mirrors the
	/// device otherwise. Registered here, on the player, the scene connects while
	/// the player is presented and disconnects when it is dismissed, so the
	/// display mirrors the app everywhere else (Apple, "Presenting content on a
	/// connected display"). Older SDKs and iOS 26 and earlier use the Info.plist
	/// role instead. The API ships with the iOS 27.0 SDK and Swift 6.4, hence the
	/// compiler check.
	private func registerExternalDisplayAccessory() {
		#if compiler(>=6.4)
		guard #available(iOS 27.0, *) else { return }
		// An iPhone or iPad app on a Mac or an Apple Vision Pro has no external
		// display to offer.
		let process = ProcessInfo.processInfo
		guard !process.isiOSAppOnMac, !process.isiOSAppOnVision else { return }
		let configuration = UISceneConfiguration(
			name: ExternalDisplaySceneDelegate.configurationName,
			sessionRole: .windowExternalDisplayNonInteractive
		)
		configuration.sceneClass = UIWindowScene.self
		configuration.delegateClass = ExternalDisplaySceneDelegate.self
		externalDisplayRegistration = registerSceneAccessory(
			.externalNonInteractive(sceneConfiguration: configuration)
		)
		#endif
	}

	var deviceScene: UIWindowScene? { viewIfLoaded?.window?.windowScene }

	var videoState: String {
		guard let layer = rendering?.displayLayer else { return "layer=none" }
		let status = switch layer.status {
		case .rendering: "rendering"
		case .failed: "failed"
		default: "unknown"
		}
		let timebase = layer.controlTimebase.map { "rate \(CMTimebaseGetRate($0))" } ?? "none"
		return "layer=\(status) timebase=\(timebase)"
	}

	func applyExternalDisplay(_ placement: ExternalDisplayPolicy.Placement) {
		guard isViewLoaded, rendering != nil else { return }
		// No picture in picture while the display shows the video: made impossible
		// before the layer leaves the device's window, in the foreground, so the
		// system hears it for the device's scene; possible again once the layer is
		// back (see PiPController.setContentAttached).
		switch placement {
		case .device:
			moveVideoContainer(to: view)
			rendering?.setPictureInPictureAvailable(true)
		case .display:
			rendering?.setPictureInPictureAvailable(false)
			moveVideoContainer(to: ExternalDisplayCoordinator.shared.videoHost ?? view)
		}
		layoutVideo()
		viewModel.setExternalDisplay(placement)
	}

	func stopPictureInPicture() {
		rendering?.stopPictureInPicture()
	}

	func pauseForLostDisplay() {
		viewModel.pauseForLostExternalDisplay()
	}

	/// Takes the video back to the device and lets the display go, when the
	/// player is dismissed. Called by the session before it dismisses, and again
	/// as the view disappears; the second call finds nothing left to do.
	func releaseExternalDisplay() {
		guard rendering != nil else { return }
		ExternalDisplayCoordinator.shared.detach(self)
	}

	/// The container carries the display layer, and so the frames mpv enqueues
	/// and the subtitles burned into them: moving it moves the whole picture
	/// without touching mpv's video output.
	private func moveVideoContainer(to host: UIView) {
		guard videoContainerView.superview !== host else { return }
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		videoContainerView.removeFromSuperview()
		// Behind everything: on the device the controls sit above it.
		host.insertSubview(videoContainerView, at: 0)
		CATransaction.commit()
	}
}
#endif
