import Combine
import ExpoModulesCore
import Foundation
import QuartzCore
import UIKit

/// Fast-ticking playback clock, deliberately isolated from PlayerViewModel.
/// The display link writes ~30Hz while playing; if those writes fired
/// PlayerViewModel.objectWillChange, every observing view would rebuild each
/// frame — and rebuilding the button behind a presented UIMenu makes iOS
/// gray out its items and drop their actions. Only views that render
/// time/progress observe this object; the menu-bearing bars observe
/// PlayerViewModel alone and must never take a dependency on it.
final class PlaybackTimeModel: ObservableObject {
	/// Interpolated position for smooth scrubber/time-label motion between
	/// the renderer's 1Hz ticks, seconds. Never weaken the renderer's
	/// progress throttle instead — it is battery-critical.
	@Published var displayPosition: Double = 0
	@Published var cacheSeconds: Double = 0
}

/// Bridges the engine's callbacks into SwiftUI state and dual-emits every
/// engine event to the JS coordinator via `emit`. Also owns pure-UI behavior:
/// auto-hide, scrubbing state, display-position interpolation between the
/// renderer's 1Hz ticks, segment pills and the next-episode countdown.
///
/// All engine callbacks arrive on the main thread (the engine dispatches
/// them), and all UI intents come from SwiftUI — so no locking is needed.
final class PlayerViewModel: NSObject, ObservableObject {
	/// Set once, by the session: the capabilities are taken from it here.
	weak var engine: ChromeEngine? {
		didSet { refreshCapabilities() }
	}

	/// The screen of a local engine; nil for one without, whose rendering calls
	/// do nothing. Picture in picture is a rendering matter too: a remote engine
	/// reads as never in it.
	private var rendering: RenderingEngine? { engine as? RenderingEngine }

	/// What the chrome offers for the engine it holds, taken when the engine is set or JS allows
	/// Cast, as on Android, not at every SwiftUI read: the PiP button needs a screen that can
	/// float, and a remote engine drives nothing on this device.
	private(set) var capabilities = ChromeCapabilities.of(
		isRemote: false, pictureInPictureSupported: false, canChangeSpeed: true
	)

	private func refreshCapabilities() {
		capabilities = ChromeCapabilities.of(
			isRemote: isRemoteEngine(engine),
			pictureInPictureSupported: pictureInPictureSupported(by: engine),
			canChangeSpeed: engine?.canChangeSpeed ?? true,
			allowCast: allowCast
		)
	}

	// MARK: - Cast hand-off

	/// JS allows the Cast button, and sends the output sheet's texts with it.
	private(set) var allowCast = false {
		didSet { if allowCast != oldValue { refreshCapabilities() } }
	}
	private(set) var outputPickerStrings: [String: String] = [:]
	/// The receiver's connection, for the Cast button's glyph: followed while the player is up.
	@Published private(set) var castPhase: TargetPhase = .none
	private var unfollowCast: (() -> Void)?
	/// The Cast button: the session opens the output sheet over the player, from `anchor` in window points.
	var onOutputSheetRequested: ((CGRect) -> Void)?

	/// The Cast button's name and state, as the header button's: VoiceOver reads "Cast button, Connected".
	var castButtonLabel: String { str("castButton", "Cast button") }
	var castButtonState: String {
		switch castPhase {
		case .connected: return str("castConnected", "Connected")
		case .connecting: return str("castConnecting", "Connecting")
		default: return str("castNotConnected", "Not connected")
		}
	}

	/// The position bar's name for VoiceOver; its value is the elapsed time.
	var playbackPositionLabel: String { str("playbackPosition", "Playback position") }

	func followCast(_ hub: RemoteTargetHub = .shared) {
		unfollowCast?()
		castPhase = hub.snapshot.phase
		unfollowCast = hub.addListener(self)
	}

	func openOutputSheet(anchor: CGRect) {
		onOutputSheetRequested?(anchor)
	}

	/// The sheet handed the video off: paused here, JS sends the item to the receiver where the player is, read as
	/// the dismiss that follows reads it, so the stop it reports is at that same position.
	func requestCastHandOff() {
		// The sheet keeps this callback until it closes: a player torn down meanwhile hands nothing off.
		guard !isTearingDown else { return }
		// A video paused before the sheet opened stays paused when the hand-off does not go through.
		let wasPlaying = isPlaying
		// A group joined while the sheet was open owns playback: JS refuses the hand-off and the group plays on.
		if !isSyncPlayActive { engine?.pause() }
		// The item played here: in JS, an in-place swap may already hold the next one.
		var payload: [String: Any] = ["positionSec": position, "wasPlaying": wasPlaying]
		if let currentItemId { payload["itemId"] = currentItemId }
		emit?("onCastHandOffRequested", payload)
	}

	/// What the technical info overlay shows: empty for an engine without a screen.
	func technicalInfo(completion: @escaping ([String: Any]) -> Void) {
		readTechnicalInfo(from: engine, completion: completion)
	}

	/// The panel's lines when JS writes them (capabilities.technicalInfoFromJs): what the TV plays.
	@Published var technicalLines: [(label: String, value: String)] = []

	/// The panel opened or closed: JS writes its lines while it is open, from the first. Emptied both ways: lines JS
	/// sent before it heard of a close land on the closed panel.
	func technicalInfoShown(_ shown: Bool) {
		guard capabilities.technicalInfoFromJs else { return }
		technicalLines = []
		emit?(shown ? "onTechnicalInfoRequested" : "onTechnicalInfoClosed", [:])
	}
	var emit: ((String, [String: Any]) -> Void)?
	var onDismissRequested: ((PlayerDismissReason) -> Void)?
	#if os(iOS)
	/// The picture in picture window opened or closed, `isRestore` for a close that returns to the player: the session
	/// moves the screen with it.
	var onPictureInPictureChanged: ((_ isActive: Bool, _ isRestore: Bool, _ suspended: Bool) -> Void)?
	/// The window starts opening, `isRequested` for the player's button: the session can move the screen already.
	var onPictureInPictureWillStart: ((_ isRequested: Bool) -> Void)?
	/// The session shows the screen again, then answers.
	var onScreenNeeded: ((_ completion: @escaping (Bool) -> Void) -> Void)?
	#endif
	/// Set by the view controller — it owns the orientation mask.
	var onRotateRequested: (() -> Void)?
	/// tvOS: set by the view controller — it owns the window's
	/// AVDisplayManager (HDR display criteria).
	var onHDRModeDetected: ((HDRMode, Double) -> Void)?

	// MARK: - Playback state

	@Published var isPlaying = false
	@Published var isBuffering = true
	@Published var isReadyToSeek = false
	/// Authoritative position from the renderer (~1Hz), seconds. Not
	/// published on purpose — no view renders it, and publishing would fire
	/// objectWillChange once per second for every observer.
	private(set) var position: Double = 0
	@Published var duration: Double = 0
	/// A Live TV channel: the stream has no start, no end and no resume point,
	/// so nothing seeks it and the chrome shows LIVE where a film has its bar
	/// and its times.
	@Published private(set) var isLive = false
	/// The ticking values live here, not on this object — see
	/// PlaybackTimeModel. Views that render them observe `time` explicitly.
	let time = PlaybackTimeModel()

	/// Proxies so internal logic keeps reading/writing the clock naturally.
	/// Views must NOT rely on these for updates — observe `time`.
	var displayPosition: Double {
		get { time.displayPosition }
		set { time.displayPosition = newValue }
	}
	var cacheSeconds: Double {
		get { time.cacheSeconds }
		set { time.cacheSeconds = newValue }
	}
	@Published var speed: Double = 1.0
	/// Press-and-hold 2× is engaged. Purely transient: the pre-hold speed is
	/// restored on release and never persisted (no onSpeedChange emit).
	@Published var isHoldSpeedActive = false
	@Published var isPipActive = false
	/// Where the video is, from ExternalDisplayPolicy. Set by the view controller,
	/// which moves it.
	@Published private(set) var externalDisplay = ExternalDisplayPolicy.Placement.device
	@Published var errorMessage: String?
	@Published var isZoomedToFill = false
	@Published var subtitleScale: Double = 1.0
	@Published var subtitleScaleLocked = false
	@Published var subtitlesAtTop = false
	/// Session-scoped A/V sync offsets (seconds) and softvol gain (percent).
	/// Reset to neutral when the played item changes; re-applied to the
	/// engine on every stream swap because mpv properties persist on the
	/// handle across loadfile.
	@Published var subtitleDelay: Double = 0
	@Published var audioDelay: Double = 0
	@Published var volumeBoostPercent = 100
	/// Speech-clarity EQ (bass cut + presence lift). Session-scoped like the
	/// sync offsets: reset when the item changes, re-applied on stream swaps.
	@Published var dialogueBoostEnabled = false
	/// Accessibility mono downmix. Same session-scoped lifecycle as the
	/// dialogue boost.
	@Published var monoAudioEnabled = false

	// MARK: - UI state

	@Published var controlsVisible = true {
		didSet { updateOnScreenPeople() }
	}
	/// VLC-style lock mode: chrome hidden and taps ignored except for a
	/// transient unlock pill. Survives episode changes on purpose — it's a
	/// hands-off viewing mode.
	@Published var controlsLocked = false
	@Published var unlockButtonRevealed = false
	/// Hardware volume press while the chrome is hidden briefly shows just the
	/// volume slider (mirror of the JS AudioSlider auto-reveal).
	@Published var volumeSliderRevealed = false
	/// Vertical brightness drag while the chrome is hidden shows just the
	/// brightness slider as feedback.
	@Published var brightnessSliderRevealed = false
	@Published var isScrubbing = false {
		didSet { updateOnScreenPeople() }
	}
	/// Who is on screen, looked for while the controls are up.
	let onScreenPeople = OnScreenPeopleModel()
	/// The menu offers it: this device can tell faces apart, and this title has a cast to recognize.
	@Published private(set) var canNameOnScreenPeople = false
	@Published private(set) var namesOnScreenPeople = true
	@Published var scrubPosition: Double = 0
	@Published var showTechnicalInfo = false
	@Published var showEpisodeList = false
	@Published var syncPlay: SyncPlayStateRecord?
	@Published var showSyncPlayQueue = false
	private let syncPlayScheduler = SyncPlayCommandScheduler()
	private var pendingSeekTarget: Double?
	/// A user seek or scrub waits for the load's file to open; see OpeningGate.
	var canSeek: Bool { canSeekNow && duration > 0 }
	private var canSeekNow: Bool {
		OpeningGate.canSeek(
			isLive: isLive, isRemote: isRemoteEngine(engine), inGroup: isSyncPlayActive,
			isFileLoaded: isReadyToSeek)
	}
	var isSyncPlayActive: Bool { syncPlay != nil }
	@Published var showSubtitleScaleControl = false
	#if os(tvOS)
	/// Transient transport-bar reveal after a blind arrow jump with the
	/// chrome hidden (see flashSeekFeedback()).
	@Published var seekFeedbackVisible = false
	private var seekFeedbackTask: Task<Void, Never>?
	#endif
	#if os(iOS)
	/// Direction of the last double-tap jump (true = forward) while its
	/// feedback pill is showing; nil once the pill has faded. Lives outside
	/// controlsVisible so the pill shows over clean video too.
	@Published var doubleTapSeekForward: Bool?
	private var doubleTapSeekFeedbackTask: Task<Void, Never>?
	#endif
	@Published var showSubtitleSearch = false

	// MARK: - Content state

	@Published var metadata: MetadataRecord?
	@Published var chapters: [ChapterRecord] = []
	@Published var segments: [MediaSegmentRecord] = []
	@Published var activeSegment: MediaSegmentRecord?
	/// Set for a few seconds after an automatic skip so the UI can say what it
	/// did. Auto-skip is otherwise silent and looks like the video jumped.
	@Published var skippedSegmentNotice: String?

	/// Segments already auto-skipped, keyed by type and bounds, so a position
	/// that bounces back inside the range cannot loop the seek. Cleared when a
	/// new set of segments arrives.
	private var autoSkippedSegmentIds: Set<String> = []
	/// When playback last became genuinely stable. Auto-skip waits on this:
	/// seeking a transcode the instant the first frame lands asks for a segment
	/// it has not produced yet and stalls (JS parity: AUTO_SKIP_ARM_DELAY_MS).
	private var autoSkipStableSince: Date?
	private var noticeDismissTask: Task<Void, Never>?
	@Published var nextEpisode: NextEpisodeRecord?
	/// Non-nil while the next-episode countdown card is up.
	@Published var countdownRemaining: Double?
	/// The "Are you still watching?" card, shown at EOF when the autoplay
	/// episode cap is reached (nextEpisode.stillWatchingRequired).
	@Published var showStillWatching = false
	@Published var subtitleMenu: [TrackMenuItemRecord] = []
	@Published var audioMenu: [TrackMenuItemRecord] = []
	@Published var qualityMenu: [TrackMenuItemRecord] = []
	// Subtitle search sheet state — driven by JS via updateSubtitleSearch.
	@Published var subtitleSearchStatus = "idle"
	@Published var subtitleSearchResults: [SubtitleSearchResultRecord] = []
	@Published var subtitleSearchError: String?
	@Published var subtitleSearchLanguage = "eng"
	/// Result id a download is in flight for (row spinner).
	@Published var downloadingResultId: String?
	@Published var episodeList: [EpisodeListItemRecord] = []
	/// Custom proxy auth headers for the thumbnails above (see RemoteImage).
	@Published var imageHeaders: [String: String]?
	@Published var trickplay: TrickplayProvider?
	/// Active sleep-timer preset (nil = off). Only the selection is published —
	/// the countdown itself is a wall-clock deadline, so nothing rebuilds the
	/// menu-bearing bar while a menu is open.
	@Published private(set) var sleepTimerMinutes: Int?

	/// mpv's own mute, toggled from the controls. Survives a stream swap the
	/// same way the device volume does: it belongs to the session, not to the
	/// item. The renderer re-applies it when mpv is re-created.
	@Published private(set) var isPlayerMuted = false

	/// Output volume at zero or mpv muted. What the mute button draws and what
	/// JS is told. Two sources OR-ed because neither covers every platform,
	/// mirroring `useMuteState` in the JS player controls.
	@Published private(set) var isMuted = false

	#if os(iOS)
	/// System volume/brightness for the side sliders; the show* flags gate the
	/// UI. iOS-only: tvOS has no writable volume/brightness (remote/HDMI-CEC own
	/// them). Made for a local engine only, by followSystemControls(): a remote
	/// one drives the TV, not this phone, and the volume controller reads the
	/// audio session as it is made, a call to the audio server. Lazy, so a
	/// remote chrome, which never shows the sliders, never makes them.
	private(set) lazy var volumeController = makeVolumeController()
	private(set) lazy var brightnessController = SystemBrightnessController()
	#endif

	private(set) var playMethod: String?
	private(set) var transcodeReasons: [String] = []
	private(set) var autoQuality: String?
	private(set) var seekForwardSec: Double = 10
	private(set) var seekBackwardSec: Double = 10
	private(set) var hapticsEnabled = true
	private(set) var showVolumeSlider = true
	private(set) var showBrightnessSlider = true
	private(set) var horizontalSwipeSeekEnabled = true
	private(set) var brightnessSwipeEnabled = true
	private(set) var volumeSwipeEnabled = true
	private(set) var holdToSpeedEnabled = true
	private(set) var holdToSpeedRate: Double = 2.0
	private(set) var pinchToZoomEnabled = true
	private(set) var doubleTapToSeekEnabled = false
	private(set) var confirmExitEnabled = true
	private(set) var subtitleSearchEnabled = false
	private(set) var subtitleSearchLanguages: [SubtitleSearchLanguageRecord] = []
	private(set) var videoWidth: Int?
	private(set) var videoHeight: Int?
	private(set) var uiStrings: [String: String] = [:]

	/// Localized label from JS i18n with an English fallback.
	func str(_ key: String, _ fallback: String) -> String {
		let value = uiStrings[key]
		return (value?.isEmpty == false) ? value! : fallback
	}

	// MARK: - Internals

	private var autoHideTask: Task<Void, Never>?
	private var countdownTask: Task<Void, Never>?
	private var volumeRevealTask: Task<Void, Never>?
	private var brightnessRevealTask: Task<Void, Never>?
	private var unlockRevealTask: Task<Void, Never>?
	private var sleepTimerTask: Task<Void, Never>?
	/// Read by the bottom bar's countdown label at render time — deliberately
	/// not @Published (a 1Hz tick would rebuild menu-bearing views).
	private(set) var sleepTimerEndDate: Date?
	/// Throttle for touchInteractionOccurred.
	private var lastTouchResetTime: CFTimeInterval = 0
	/// Chapter under the thumb during a scrub — a haptic tick fires when it
	/// changes (crossing a chapter mark).
	private var lastScrubChapterIndex: Int?
	#if os(iOS)
	private lazy var selectionGenerator = UISelectionFeedbackGenerator()
	#endif
	private var displayLink: CADisplayLink?
	private var lastTickTimestamp: CFTimeInterval = 0
	/// mpv reports "unpaused" while the stream is still loading — without this
	/// gate the interpolation clock counts up from the seed position and then
	/// snaps back on the first real progress tick.
	private var hasAuthoritativePosition = false
	/// User canceled the countdown — stays canceled until the next load().
	private var countdownCanceled = false
	/// An episode-change request was already emitted for this item (countdown
	/// fire or explicit tap/selection) — without this latch the arm condition
	/// re-triggers on the next progress tick (JS is still negotiating the next
	/// stream) and a second onNextEpisodeRequested fires mid-swap.
	private var countdownFired = false
	/// Set on every user/remote seek; the next progress tick reports
	/// didSeek=true so the JS coordinator sends an immediate progress report.
	private var pendingSeekReport = false
	/// Speed to restore when the press-and-hold 2× gesture releases.
	private var speedBeforeHold: Double?
	/// Item the current config belongs to — gates the countdownCanceled reset.
	private var currentItemId: String?
	private var isTearingDown = false
	/// Scrubbing pauses playback; resume on release only if it was playing.
	private var wasPlayingBeforeScrub = false
	/// The item the drag started on: a remote target can leave it before the release.
	private var scrubOrigin = ScrubOrigin(itemId: nil)
	/// The group's last command left this decoder playing. A pause that
	/// arrives while this is set did not come from the group.
	private var syncPlayExpectsPlaying = false
	/// A pause asked for from the PiP window, held until it is clear the
	/// window is not being closed.
	private var pendingPipPause: DispatchWorkItem?
	/// How long that pause is held, in seconds. Long enough for AVKit to
	/// announce the stop, short enough to pass as a button press.
	private static let pipPauseHold: TimeInterval = 0.4
	/// See SyncPlayPipSkipBracket: the pauses AVKit sends with a PiP skip.
	private var pipSkipBracket = SyncPlayPipSkipBracket()
	#if os(iOS)
	private lazy var impactGenerator = UIImpactFeedbackGenerator(style: .light)
	#endif

	private let autoHideDelay: TimeInterval = 4
	/// How often the delay looks at what is open or held: nothing says when a
	/// menu closes.
	private let autoHideLookInterval: TimeInterval = 0.25
	/// Whether a menu, a sheet or an alert is open over the player. The view
	/// controller answers (UIViewController.hasOpenOverlay).
	var hasOpenOverlay: () -> Bool = { false }
	/// VoiceOver reads the controls one by one, which takes longer than the delay.
	var isVoiceOverRunning: () -> Bool = { UIAccessibility.isVoiceOverRunning }
	/// Mirrors utils/subtitles.ts for mobile iOS MPV.
	private let subtitleScaleMultiplier = 0.6 * 1.25 * 1.35

	/// tvOS uses focusable presets; iOS uses the in-player slider.
	static let subtitleScalePresets: [Double] = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3]
	/// Sync offsets in seconds; positive delays the track. Presets rather
	/// than a stepper so both fit the existing UIMenu-based UI.
	static let syncOffsetPresets: [Double] = [-5, -2, -1, -0.5, -0.25, 0, 0.25, 0.5, 1, 2, 5]
	static let volumeBoostPresets: [Int] = [100, 125, 150, 200]
	static let sleepTimerPresetMinutes: [Int] = [15, 30, 45, 60, 90, 120]

	#if os(iOS)
	/// The local player's system volume and brightness, made with its session,
	/// as they were with the view model before a remote engine could hold it.
	func followSystemControls() {
		_ = volumeController
		_ = brightnessController
	}

	private func makeVolumeController() -> SystemVolumeController {
		let controller = SystemVolumeController()
		controller.onExternalChange = { [weak self] in
			self?.revealVolumeSliderTransiently()
		}
		// Mute transitions (hardware buttons or the in-player slider hitting
		// zero) surface to JS, which may auto-enable subtitles while muted
		// (subtitlesOnMute setting) and revert when sound returns. iOS-only:
		// tvOS volume lives in the TV/receiver (remote/HDMI-CEC) and is
		// invisible to the app, so no mute event can ever fire there.
		muteDetectionCancellable = controller.$volume
			.removeDuplicates()
			.sink { [weak self] value in
				self?.detectMuteTransition(volume: value)
			}
		return controller
	}

	private var muteDetectionCancellable: AnyCancellable?
	private var lastVolumeForMuteDetection: Double?

	private func detectMuteTransition(volume: Double) {
		let isSeed = lastVolumeForMuteDetection == nil
		lastVolumeForMuteDetection = volume
		// The first sink delivery is the current volume at init — seed only,
		// so a player opened while already muted doesn't fire an event.
		refreshMuteState(emitting: !isSeed)
	}
	#endif

	// MARK: - Mute

	/// Output volume at zero, where the app can see it at all. Always false on
	/// tvOS: the volume lives in the TV or the receiver over HDMI-CEC.
	private var deviceMuted: Bool {
		#if os(iOS)
		guard let volume = lastVolumeForMuteDetection else { return false }
		return volume <= 0.0001
		#else
		return false
		#endif
	}

	private var lastEmittedMute: Bool?

	/// Recompute the combined state and tell JS when it flipped. `emitting` is
	/// false for the seed delivery at init, so a player opened while already
	/// muted records the state without firing an event for it.
	private func refreshMuteState(emitting: Bool = true) {
		let muted = deviceMuted || isPlayerMuted
		isMuted = muted
		let changed = muted != lastEmittedMute
		lastEmittedMute = muted
		guard emitting, changed else { return }
		emit?("onMuteStateChanged", [
			"muted": muted,
			"positionSec": displayPosition,
		])
	}

	/// Mute mpv itself, leaving the output volume alone. This is the only mute
	/// path on tvOS, and the fallback on Android boxes wired to a receiver that
	/// reports a fixed volume.
	func toggleMute() {
		isPlayerMuted.toggle()
		engine?.setMute(isPlayerMuted)
		haptic()
		refreshMuteState()
	}

	/// Light impact on control interactions; disabled via settings
	/// (disableHapticFeedback → ui.hapticsEnabled=false).
	func haptic() {
		#if os(iOS)
		guard hapticsEnabled else { return }
		impactGenerator.impactOccurred()
		#endif
	}

	// MARK: - Config application

	func syncStr(_ key: String, _ fallback: String) -> String {
		syncPlay?.strings[key] ?? fallback
	}

	func updateSyncPlay(_ state: SyncPlayStateRecord?) {
		syncPlayScheduler.updateMembership(
			groupId: state?.groupId, playlistItemId: state?.currentPlaylistItemId)
		// A scrub armed in a group never paused the decoder. Once membership
		// changes it must not "resume" a player the group reset just paused.
		if (state == nil) != (syncPlay == nil) {
			wasPlayingBeforeScrub = false
			syncPlayExpectsPlaying = false
		}
		syncPlay = state
		if state == nil { showSyncPlayQueue = false; return }
		// Group time has one speed. Local episode countdowns, sleep timers and
		// automatic segment jumps cannot advance one participant independently.
		cancelCountdownTask()
		// This runs on every state push. An unchanged write still republishes,
		// and a rebuild under an open Menu greys it out.
		if countdownRemaining != nil { countdownRemaining = nil }
		if showStillWatching { showStillWatching = false }
		if sleepTimerMinutes != nil { clearSleepTimer() }
		isHoldSpeedActive = false
		speedBeforeHold = nil
		if speed != 1 { speed = 1; engine?.setSpeed(speed: 1) }
	}

	func syncPlayAction(_ action: String, _ fields: [String: Any] = [:]) {
		guard let state = syncPlay, !isTearingDown,
			state.connected || action == "leave" || action == "suspend" else { return }
		var payload = fields
		payload["action"] = action
		emit?("onSyncPlayAction", payload)
		scheduleAutoHide()
	}

	func openSyncPlayQueue() {
		guard isSyncPlayActive else { return }
		#if os(tvOS)
		// The TV panel is a focus overlay: the chrome goes, so its buttons
		// are the only focusable content (closeSyncPlayQueue brings it back).
		controlsVisible = false
		#endif
		showSyncPlayQueue = true
		autoHideTask?.cancel()
	}

	func closeSyncPlayQueue() {
		showSyncPlayQueue = false
		showControls()
	}

	func cancelSyncPlayCommands() { syncPlayScheduler.cancel() }

	func applySyncPlayCommand(_ record: SyncPlayCommandRecord, completion: @escaping (Bool) -> Void) {
		guard !isTearingDown, let state = syncPlay,
			record.command == "Stop" ||
			state.playlist.first(where: { $0.playlistItemId == record.playlistItemId })
				.map({ $0.itemId == currentItemId }) == true
		else { completion(false); return }
		let command = SyncPlayCommandScheduler.Command(
			id: record.commandId, groupId: record.groupId,
			playlistItemId: record.playlistItemId, kind: record.command,
			executeAtMs: record.executeAtMs, positionSec: record.positionSec)
		syncPlayScheduler.schedule(command, execute: { [weak self] command, target in
			guard let self, !self.isTearingDown else { return }
			self.syncPlayExpectsPlaying = command.kind == "Unpause"
			switch command.kind {
			case "Stop":
				self.engine?.pause()
				self.onDismissRequested?(.programmatic)
			case "Unpause":
				if abs(self.position - target) > 0.1 { self.seekLocally(to: target, trackOnly: false) }
				self.engine?.play()
			case "Pause":
				self.engine?.pause()
				// position is a throttled tick; matching it does not prove the
				// decoder has stopped at the group's authoritative position.
				self.seekLocally(to: target, trackOnly: false, exact: true)
			case "Seek":
				self.engine?.pause()
				self.seekLocally(to: target, trackOnly: false)
			default: break
			}
		}, completion: completion)
	}

	/// Losing foreground without PiP withdraws this session from the barrier.
	/// A window that is still on its way up counts: if it fails to appear,
	/// the PiP change handler or the start timeout withdraws instead. So does
	/// an external display that still shows the video (the device was locked):
	/// it follows the group.
	@discardableResult
	func syncPlayDidEnterBackground() -> Bool {
		guard isSyncPlayActive, rendering?.isPictureInPictureActive() != true,
			rendering?.isPictureInPictureStarting != true,
			externalDisplay != .display
		else { return false }
		withdrawFromSyncPlay()
		return true
	}

	private func withdrawFromSyncPlay() {
		// Leave first: canceling resolves the pending command as not applied,
		// which JS reads as a playback failure while it is still a member.
		syncPlayExpectsPlaying = false
		pendingPipPause?.cancel()
		pendingPipPause = nil
		// "suspend", not "leave": the user did not ask to go, so JS rejoins
		// the group when the app is back in front.
		syncPlayAction("suspend")
		cancelSyncPlayCommands()
		engine?.pause()
	}

	func apply(config: PlayerPresentConfigRecord) {
		syncPlayExpectsPlaying = false
		isLive = config.stream.isLive
		// The sticky countdown cancel survives same-item swaps (track/bitrate
		// re-negotiation goes through load() too) and resets only when the
		// played item actually changes.
		let newItemId = config.metadata?.itemId
		let sameItem = newItemId != nil && newItemId == currentItemId
		// Until the new stream reports its own length (see OpeningLength).
		duration = OpeningLength.value(
			sameItem: sameItem, shown: duration, hint: config.metadata?.durationSec, isLive: isLive)
		if !sameItem {
			countdownCanceled = false
			countdownFired = false
			// Sync offsets and gain are per-item compensations — a same-item
			// swap (track/bitrate renegotiation) keeps them, a new item
			// starts neutral.
			subtitleDelay = 0
			audioDelay = 0
			volumeBoostPercent = 100
			dialogueBoostEnabled = false
			monoAudioEnabled = false
			// A new item invalidates the previous item's search results.
			subtitleSearchStatus = "idle"
			subtitleSearchResults = []
			subtitleSearchError = nil
			downloadingResultId = nil
			subtitleSearchLanguage = config.ui.subtitleSearchDefaultLanguage
		}
		currentItemId = newItemId
		metadata = config.metadata
		imageHeaders = config.imageHeaders
		onScreenPeople.frame = { [weak self] in self?.rendering?.latestFrame }
		onScreenPeople.position = { [weak self] in self?.position ?? 0 }
		onScreenPeople.setPeople(config.people, of: newItemId, headers: config.imageHeaders)
		canNameOnScreenPeople = OnScreenPeopleModel.isSupported && !config.people.isEmpty
		namesOnScreenPeople = onScreenPeople.isEnabled
		chapters = config.chapters.sorted { $0.startSec < $1.startSec }
		segments = config.segments
		nextEpisode = config.nextEpisode
		episodeList = config.episodeList
		subtitleMenu = config.tracks?.subtitles ?? []
		audioMenu = config.tracks?.audio ?? []
		qualityMenu = config.tracks?.quality ?? []
		trickplay = config.trickplay.map { TrickplayProvider(config: $0) }
		playMethod = config.stream.playMethod
		transcodeReasons = config.stream.transcodeReasons
		autoQuality = config.stream.autoQuality
		videoWidth = config.stream.videoWidth
		videoHeight = config.stream.videoHeight
		// Skip times are persisted settings that arrive unvalidated; a
		// non-finite value would poison seek targets.
		seekForwardSec = config.ui.seekForwardSec.isFinite ? max(1, config.ui.seekForwardSec) : 10
		seekBackwardSec = config.ui.seekBackwardSec.isFinite ? max(1, config.ui.seekBackwardSec) : 10
		hapticsEnabled = config.ui.hapticsEnabled
		showVolumeSlider = config.ui.showVolumeSlider
		showBrightnessSlider = config.ui.showBrightnessSlider
		horizontalSwipeSeekEnabled = config.ui.horizontalSwipeSeekEnabled
		brightnessSwipeEnabled = config.ui.brightnessSwipeEnabled
		volumeSwipeEnabled = config.ui.volumeSwipeEnabled
		holdToSpeedEnabled = config.ui.holdToSpeedEnabled
		holdToSpeedRate = config.ui.holdToSpeedRate
		pinchToZoomEnabled = config.ui.pinchToZoomEnabled
		doubleTapToSeekEnabled = config.ui.doubleTapToSeekEnabled
		confirmExitEnabled = config.ui.confirmExitEnabled
		subtitleSearchEnabled = config.ui.subtitleSearchEnabled
		subtitleSearchLanguages = config.ui.subtitleSearchLanguages
		subtitleScale = config.subtitleStyle?.scale ?? 1.0
		subtitleScaleLocked = config.subtitleStyle?.scaleLocked ?? false
		subtitlesAtTop = config.subtitleStyle?.alignY == "top"
		uiStrings = config.ui.strings
		allowCast = config.ui.allowCast
		outputPickerStrings = config.ui.outputPickerStrings
		updateSyncPlay(config.syncPlay)
		position = config.stream.startPositionSec ?? 0
		displayPosition = position
		hasAuthoritativePosition = false
		showControls()
	}

	/// Reset transient state before an in-place stream swap (re-negotiation
	/// or episode change) — the view controller stays presented.
	func prepareForReload() {
		cancelSyncPlayCommands()
		pendingSeekTarget = nil
		// Drop before the swap: startStream rewrites the engine speed from the
		// new config, and a release after that must not restore a stale one.
		isHoldSpeedActive = false
		speedBeforeHold = nil
		isBuffering = true
		isReadyToSeek = false
		isScrubbing = false
		scrubPosition = 0
		// The length stays: apply(config:) keeps it for the same item and sets
		// the next one's.
		cacheSeconds = 0
		activeSegment = nil
		cancelCountdownTask()
		countdownRemaining = nil
		showStillWatching = false
		showEpisodeList = false
		// A server-side subtitle download lands via this reload path — the
		// sheet's job is done.
		showSubtitleSearch = false
		downloadingResultId = nil
		errorMessage = nil
	}

	// MARK: - Late-arriving data pushes (from JS)

	func updateSegments(_ newSegments: [MediaSegmentRecord]) {
		segments = newSegments
		// A new set means a new item (or changed settings): let auto-skip run
		// again, and make it re-earn its arming delay on the fresh timeline.
		autoSkippedSegmentIds.removeAll()
		autoSkipStableSince = nil
	}

	func updateNextEpisode(_ next: NextEpisodeRecord?) {
		nextEpisode = next
	}

	func updateChapters(_ newChapters: [ChapterRecord]) {
		chapters = newChapters.sorted { $0.startSec < $1.startSec }
	}

	func updateTrickplay(_ config: TrickplayRecord?) {
		trickplay = config.map { TrickplayProvider(config: $0) }
	}

	func updateTrackMenus(_ menus: TrackMenusRecord) {
		subtitleMenu = menus.subtitles
		audioMenu = menus.audio
		qualityMenu = menus.quality
	}

	func updateMetadata(_ newMetadata: MetadataRecord) {
		metadata = newMetadata
	}

	func updateEpisodeList(_ episodes: [EpisodeListItemRecord]) {
		episodeList = episodes
	}

	// MARK: - User intents

	func toggleControls() {
		if controlsLocked {
			// Locked chrome swallows taps; they only toggle the unlock pill.
			if unlockButtonRevealed {
				unlockRevealTask?.cancel()
				unlockButtonRevealed = false
			} else {
				revealUnlockButton()
			}
			return
		}
		if controlsVisible {
			// The device is the remote while the display shows the video.
			guard externalDisplay != .display else { return }
			controlsVisible = false
			autoHideTask?.cancel()
		} else {
			showControls()
		}
	}

	/// Locked controls stay locked whatever asks for them (a pause, which an
	/// unplugged display or headphones cause, a new item, an error, whose card
	/// shows on its own): only unlocking shows them.
	func showControls() {
		guard !controlsLocked else { return }
		controlsVisible = true
		scheduleAutoHide()
	}

	func toggleOnScreenPeople() {
		onScreenPeople.setEnabled(!onScreenPeople.isEnabled)
		namesOnScreenPeople = onScreenPeople.isEnabled
		scheduleAutoHide()
	}

	private func updateOnScreenPeople() {
		onScreenPeople.setControlsShown(controlsVisible && !isScrubbing && !isTearingDown)
	}

	/// Every control interaction calls this to give the overlay its whole
	/// delay again. The delay only runs while nothing is open or held: hiding
	/// unmounts the bar, and an open menu goes with it.
	func scheduleAutoHide() {
		autoHideTask?.cancel()
		// A remote control keeps its controls up: nothing under them to uncover.
		guard capabilities.autoHide else { return }
		autoHideTask = Task { @MainActor [weak self, autoHideDelay, autoHideLookInterval] in
			// Read from the clock: a sleep lasts a little longer than asked, and there are many.
			var freeSince = CACurrentMediaTime()
			while CACurrentMediaTime() - freeSince < autoHideDelay {
				try? await Task.sleep(nanoseconds: UInt64(autoHideLookInterval * 1_000_000_000))
				// Hidden meanwhile: showing them again starts a new delay.
				guard !Task.isCancelled, let self, self.controlsVisible else { return }
				if !self.canAutoHide { freeSince = CACurrentMediaTime() }
			}
			self?.controlsVisible = false
		}
	}

	private var canAutoHide: Bool {
		isPlaying && !isScrubbing && !isBuffering && !isHoldingSlider && !showEpisodeList
			&& !showSyncPlayQueue && !showSubtitleSearch && !showSubtitleScaleControl && !showTechnicalInfo
			&& errorMessage == nil && externalDisplay != .display && !isVoiceOverRunning() && !hasOpenOverlay()
	}

	/// A finger is on the volume or the brightness.
	private var isHoldingSlider: Bool {
		#if os(iOS)
		return volumeController.isUserInteracting || brightnessController.isUserInteracting
		#else
		return false
		#endif
	}

	/// Blanket reset on any touch-down over the overlay. The per-action
	/// scheduleAutoHide calls fire on touch-UP, so a press landing near the
	/// end of the 4s window could watch the chrome vanish mid-press — this
	/// re-arms at press START instead. Throttled: continuous drags stream
	/// touch events every frame and shouldn't churn a Task each one.
	func touchInteractionOccurred() {
		guard controlsVisible, !controlsLocked else { return }
		let now = CACurrentMediaTime()
		guard now - lastTouchResetTime > 0.5 else { return }
		lastTouchResetTime = now
		scheduleAutoHide()
	}

	func togglePlayPause() {
		guard let engine else { return }
		haptic()
		if isSyncPlayActive {
			syncPlayAction(engine.isPaused() ? "play" : "pause")
			return
		}
		if engine.isPaused() {
			engine.play()
		} else {
			engine.pause()
		}
		scheduleAutoHide()
	}

	func seek(to target: Double) {
		// Every user seek ends here: the screen, the remote, the lock screen,
		// Control Center, the picture in picture window, a group's seek.
		guard target.isFinite, !isLive else { return }
		// mpv drops a seek asked for before the file has opened; see OpeningGate.
		guard canSeekNow else { return }
		if isSyncPlayActive {
			let clamped = max(0, duration > 0 ? min(target, duration) : target)
			syncPlayAction("seek", ["positionSec": clamped])
			return
		}
		seekLocally(to: target, trackOnly: true)
	}

	private func seekLocally(to target: Double, trackOnly: Bool, exact: Bool = false) {
		// A group's correction reaches here without seek(to:).
		guard !isLive else { return }
		let clamped = max(0, duration > 0 ? min(target, duration) : target)
		pendingSeekReport = true
		pendingSeekTarget = clamped
		if trackOnly {
			position = clamped
			displayPosition = clamped
		} else if isBuffering, !isScrubbing {
			// No tick shows a group's target before the first frame. `position` stays:
			// the group's Unpause compares it to redo a seek mpv dropped.
			displayPosition = clamped
		}
		engine?.seekTo(position: clamped, exact: exact)
		// Move JS's tracked position with the seek right away rather than on
		// the next time-pos tick: at teardown JS takes the later of its tracked
		// position and `position` above, so a backward seek has to lower the
		// tracked value first or an exit before that tick reports the pre-seek
		// position. trackingOnly keeps this tick out of the progress reports:
		// it carries the requested target and mpv may still snap to a nearby
		// keyframe, so the report rides the next authoritative tick (didSeek).
		if trackOnly && !isTearingDown {
			emit?("onProgress", [
				"position": clamped,
				"duration": duration,
				"progress": duration > 0 ? clamped / duration : 0,
				"cacheSeconds": cacheSeconds,
				"trackingOnly": true,
			])
		}
		scheduleAutoHide()
	}

	/// Incoming coordinator corrections bypass the user-request path.
	func seekFromCoordinator(to target: Double) {
		guard target.isFinite else { return }
		seekLocally(to: target, trackOnly: !isSyncPlayActive)
	}

	func seekForward() {
		guard canSeekNow else { return }
		haptic()
		seek(to: displayPosition + seekForwardSec)
	}

	func seekBackward() {
		guard canSeekNow else { return }
		haptic()
		seek(to: displayPosition - seekBackwardSec)
	}

	#if os(iOS)
	/// Double tap on empty video: right half jumps forward, left half back
	/// (settings.enableDoubleTapToSeek). Same guards as the surface drag —
	/// lock mode and end-of-playback overlays swallow the gesture.
	func doubleTapSeek(forward: Bool) {
		guard doubleTapToSeekEnabled, !isLive, !controlsLocked, !showStillWatching,
			errorMessage == nil, canSeek
		else { return }
		seekWithPill(forward: forward)
	}

	/// Seeks one step and flashes the chrome's pill on that side. The remote artwork's double tap calls it
	/// directly: no setting gates it there, as no single tap shares the artwork with it.
	func seekWithPill(forward: Bool) {
		if forward {
			seekForward()
		} else {
			seekBackward()
		}
		doubleTapSeekForward = forward
		doubleTapSeekFeedbackTask?.cancel()
		doubleTapSeekFeedbackTask = Task { [weak self] in
			try? await Task.sleep(nanoseconds: 800_000_000)
			guard !Task.isCancelled, let self else { return }
			await MainActor.run { self.doubleTapSeekForward = nil }
		}
	}
	#endif

	// MARK: Scrubbing

	func beginScrub() {
		// Scrubbing pauses: on a channel that would only stall it.
		guard canSeek else { return }
		isScrubbing = true
		scrubOrigin = ScrubOrigin(itemId: engine?.currentItemId)
		scrubPosition = displayPosition
		lastScrubChapterIndex = chapters.isEmpty ? nil : chapterIndex(at: scrubPosition)
		// Pause while scrubbing; endScrub resumes only if it was playing
		// (mirror of the JS player's useVideoSlider). A remote target keeps
		// playing through the drag: pausing it would stall its stream for nothing.
		wasPlayingBeforeScrub = isPlaying && capabilities.pausesWhileScrubbing
		if wasPlayingBeforeScrub && !isSyncPlayActive {
			engine?.pause()
		}
		autoHideTask?.cancel()
	}

	func updateScrub(fraction: Double) {
		// min/max propagate NaN, so a non-finite fraction would reach
		// scrubPosition and SwiftUI frame math unclamped.
		guard canSeek, fraction.isFinite else { return }
		scrubPosition = min(max(fraction, 0), 1) * duration
		#if os(iOS)
		// Haptic tick when the thumb crosses a chapter mark.
		if hapticsEnabled, !chapters.isEmpty {
			let index = chapterIndex(at: scrubPosition)
			if index != lastScrubChapterIndex {
				lastScrubChapterIndex = index
				selectionGenerator.selectionChanged()
			}
		}
		#endif
	}

	func endScrub() {
		// A drag the open refused (see beginScrub) ends here with no scrub to commit.
		guard isScrubbing else { return }
		let release = scrubOrigin.release(scrubPosition, currentItemId: engine?.currentItemId, targetPosition: position)
		scrubOrigin = ScrubOrigin(itemId: nil)
		isScrubbing = false
		switch release {
		case .seek(let target):
			seek(to: target)
		case .show(let shown):
			// A remote target moved to its next item under the drag: back on its position, as a tick would.
			displayPosition = shown
			lastTickTimestamp = CACurrentMediaTime()
		}
		let resume = wasPlayingBeforeScrub && !isSyncPlayActive
		wasPlayingBeforeScrub = false
		if resume { engine?.play() }
	}

	#if os(tvOS)
	/// A blind left/right jump with the chrome hidden flashes the transport
	/// bar so the user sees where the jump landed — WITHOUT entering focus
	/// mode: controlsVisible stays false, so the VC recognizers stay live
	/// and repeated presses keep jumping instead of moving button focus.
	func flashSeekFeedback() {
		seekFeedbackVisible = true
		seekFeedbackTask?.cancel()
		seekFeedbackTask = Task { [weak self] in
			try? await Task.sleep(nanoseconds: 2_500_000_000)
			guard !Task.isCancelled, let self else { return }
			await MainActor.run { self.seekFeedbackVisible = false }
		}
	}

	/// Menu while the feedback bar is up peels it away instead of asking to
	/// exit playback.
	func hideSeekFeedback() {
		seekFeedbackTask?.cancel()
		seekFeedbackVisible = false
	}
	#endif

	/// Abandon an in-flight scrub WITHOUT seeking. iOS: a pinch starting
	/// mid-drag means the horizontal movement was finger spread, not a scrub
	/// intent. tvOS: Menu while a scrub is armed abandons it (resuming only
	/// if playback was running before the scrub).
	func cancelScrub() {
		guard isScrubbing else { return }
		isScrubbing = false
		let resume = wasPlayingBeforeScrub && !isSyncPlayActive
		wasPlayingBeforeScrub = false
		if resume { engine?.play() }
		scheduleAutoHide()
	}

	// MARK: - Sync offsets, volume boost, rotation

	func setSubtitleDelay(_ seconds: Double) {
		subtitleDelay = seconds
		rendering?.setSubtitleDelay(seconds)
		scheduleAutoHide()
	}

	func setAudioDelay(_ seconds: Double) {
		audioDelay = seconds
		engine?.setAudioDelay(seconds)
		scheduleAutoHide()
	}

	func setVolumeBoost(_ percent: Int) {
		volumeBoostPercent = percent
		engine?.setVolumeBoost(percent)
		scheduleAutoHide()
	}

	func toggleDialogueBoost() {
		haptic()
		dialogueBoostEnabled.toggle()
		engine?.setDialogueBoost(dialogueBoostEnabled)
		scheduleAutoHide()
	}

	func toggleMonoAudio() {
		haptic()
		monoAudioEnabled.toggle()
		engine?.setMonoDownmix(monoAudioEnabled)
		scheduleAutoHide()
	}

	func requestRotate() {
		haptic()
		onRotateRequested?()
		scheduleAutoHide()
	}

	// MARK: - Still watching?

	/// Advance to the next episode. Emitted as a user tap so the JS
	/// coordinator resets the autoplay chain counter before advancing.
	func continueWatchingTapped() {
		haptic()
		showStillWatching = false
		emit?("onNextEpisodeRequested", [
			"reason": "userTap",
			"positionSec": displayPosition,
		])
	}

	func stillWatchingCloseTapped() {
		haptic()
		showStillWatching = false
		onDismissRequested?(.playbackEnded)
	}

	// MARK: - Lock mode

	func lockControls() {
		haptic()
		controlsLocked = true
		controlsVisible = false
		autoHideTask?.cancel()
		// Brief confirmation so the lock doesn't look like a plain hide.
		revealUnlockButton()
	}

	func unlockControls() {
		haptic()
		unlockRevealTask?.cancel()
		unlockButtonRevealed = false
		controlsLocked = false
		showControls()
	}

	private func revealUnlockButton() {
		unlockButtonRevealed = true
		unlockRevealTask?.cancel()
		unlockRevealTask = Task { [weak self] in
			try? await Task.sleep(nanoseconds: 2_500_000_000)
			guard !Task.isCancelled, let self else { return }
			await MainActor.run { self.unlockButtonRevealed = false }
		}
	}

	// MARK: Chapters

	/// Index of the chapter containing `position` (largest startSec <= it).
	func chapterIndex(at position: Double) -> Int {
		var index = -1
		for (i, chapter) in chapters.enumerated() {
			if chapter.startSec <= position {
				index = i
			} else {
				break
			}
		}
		return index
	}

	func chapterName(at position: Double) -> String? {
		let idx = chapterIndex(at: position)
		guard idx >= 0, idx < chapters.count else { return nil }
		let name = chapters[idx].name
		return (name?.isEmpty == false) ? name : nil
	}

	var currentChapterIndex: Int { chapterIndex(at: displayPosition) }

	var currentChapterName: String? { chapterName(at: displayPosition) }

	var hasPreviousChapter: Bool { !chapters.isEmpty && currentChapterIndex >= 0 }

	var hasNextChapter: Bool {
		!chapters.isEmpty && currentChapterIndex < chapters.count - 1
	}

	func goToNextChapter() {
		let idx = currentChapterIndex
		guard idx < chapters.count - 1 else { return }
		haptic()
		seek(to: chapters[idx + 1].startSec)
	}

	/// More than 3s into the current chapter restarts it; otherwise jumps to
	/// the previous one (mirror of useChapterNavigation.ts).
	func goToPreviousChapter() {
		let idx = currentChapterIndex
		guard idx >= 0 else { return }
		haptic()
		let chapterStart = chapters[idx].startSec
		if displayPosition - chapterStart > PlayerConstants.chapterRestartThreshold {
			seek(to: chapterStart)
		} else if idx > 0 {
			seek(to: chapters[idx - 1].startSec)
		} else {
			seek(to: chapterStart)
		}
	}

	// MARK: Zoom to fill

	func toggleZoomToFill() {
		guard capabilities.zoom else { return }
		haptic()
		isZoomedToFill.toggle()
		applyZoomState()
		scheduleAutoHide()
	}

	// MARK: Pinch to zoom

	/// True while a two-finger pinch is in flight (UIPinchGestureRecognizer on
	/// the VC's view). Read by the SwiftUI surface drag to stand down — a
	/// pinch's finger spread would otherwise start a scrub or yank
	/// volume/brightness. Not @Published on purpose: no view renders it.
	private(set) var isPinching = false
	/// One zoom flip per pinch — crossing the threshold repeatedly within a
	/// single continuous pinch must not toggle back and forth.
	private var pinchActionTaken = false

	func pinchBegan() {
		guard pinchToZoomEnabled, capabilities.zoom, !controlsLocked, !showStillWatching,
			errorMessage == nil
		else { return }
		isPinching = true
		pinchActionTaken = false
		// The second finger usually lands after the first already moved —
		// abandon a scrub the spread may have started.
		cancelScrub()
	}

	func pinchChanged(scale: Double) {
		guard isPinching, !pinchActionTaken else { return }
		if scale > 1.12, !isZoomedToFill {
			pinchActionTaken = true
			toggleZoomToFill()
		} else if scale < 0.88, isZoomedToFill {
			pinchActionTaken = true
			toggleZoomToFill()
		}
	}

	func pinchEnded() {
		isPinching = false
		pinchActionTaken = false
	}

	/// Zoom changes video framing; the renderer keeps subtitle layout inside
	/// the visible viewport without overwriting the selected style.
	func applyZoomState() {
		guard let rendering else { return }
		rendering.setZoomedToFill(isZoomedToFill)
		applySubtitleScale()
	}

	/// Match the embedded player's calibrated, video-relative subtitle size.
	/// MPV renders in source-video pixels, so compensate when fitting a larger
	/// video into a smaller display, capped at the shared 3× boost.
	func applySubtitleScale() {
		guard let rendering else { return }
		#if os(iOS)
		var effectiveScale = subtitleScale * subtitleScaleMultiplier
		if let videoWidth, let videoHeight, videoWidth > 0, videoHeight > 0 {
			let surface = playerSurfaceSize
			// The scale of the screen the video is on, which the view
			// controller writes to the layer: an external display's differs
			// from the device's.
			let layerScale = rendering.displayLayer.contentsScale
			let pixelScale = layerScale > 0 ? layerScale : SceneGeometry.displayScale()
			let width = Double(surface.width * pixelScale)
			let height = Double(surface.height * pixelScale)
			let widthScale = width / Double(videoWidth)
			let heightScale = height / Double(videoHeight)
			let containScale = min(widthScale, heightScale)
			if containScale > 0, containScale < 1 {
				effectiveScale *= min(1 / containScale, 3)
			}
		}
		rendering.setSubtitleScale((effectiveScale * 100).rounded() / 100)
		#else
		rendering.setSubtitleScale(subtitleScale)
		#endif
	}

	private var playerSurfaceSize: CGSize {
		guard let rendering else { return SceneGeometry.bounds().size }
		let size = rendering.displayLayer.bounds.size
		return size.width > 0 && size.height > 0 ? size : SceneGeometry.bounds().size
	}

	// MARK: Volume slider reveal

	/// Hardware volume press (or a drag on the transiently revealed pill)
	/// while the chrome is hidden: show just the volume slider for a second.
	/// The system HUD is suppressed by the hidden MPVolumeView, so without
	/// this the press would have no visible feedback.
	func revealVolumeSliderTransiently() {
		guard showVolumeSlider, !controlsVisible, !isTearingDown else { return }
		volumeSliderRevealed = true
		volumeRevealTask?.cancel()
		volumeRevealTask = Task { [weak self] in
			try? await Task.sleep(nanoseconds: 1_000_000_000)
			guard !Task.isCancelled, let self else { return }
			await MainActor.run { self.volumeSliderRevealed = false }
		}
	}

	/// Same as the volume reveal, for the brightness gesture: the vertical
	/// drag needs its pill as feedback while the chrome is hidden.
	func revealBrightnessSliderTransiently() {
		guard showBrightnessSlider, capabilities.brightness, !controlsVisible, !isTearingDown else { return }
		brightnessSliderRevealed = true
		brightnessRevealTask?.cancel()
		brightnessRevealTask = Task { [weak self] in
			try? await Task.sleep(nanoseconds: 1_000_000_000)
			guard !Task.isCancelled, let self else { return }
			await MainActor.run { self.brightnessSliderRevealed = false }
		}
	}

	// MARK: Tracks / speed

	func selectSubtitle(_ item: TrackMenuItemRecord) {
		// Selection semantics live in JS (identity resolution / stream
		// re-negotiation). Optimistically checkmark only items that do not
		// force a reload; JS pushes updateTrackMenus with the truth after
		// applying either way.
		if !item.requiresReload {
			setSelected(index: item.jellyfinIndex, in: &subtitleMenu)
		}
		emit?("onTrackSelectionRequested", [
			"kind": "subtitle",
			"jellyfinIndex": item.jellyfinIndex,
			"positionSec": displayPosition,
		])
		scheduleAutoHide()
	}

	func selectAudio(_ item: TrackMenuItemRecord) {
		if !item.requiresReload {
			setSelected(index: item.jellyfinIndex, in: &audioMenu)
		}
		emit?("onTrackSelectionRequested", [
			"kind": "audio",
			"jellyfinIndex": item.jellyfinIndex,
			"positionSec": displayPosition,
		])
		scheduleAutoHide()
	}

	// MARK: Subtitle search

	/// Open the sheet; kick off an initial search when there is nothing to
	/// show yet (fresh item or a previous error).
	func openSubtitleSearch() {
		haptic()
		showSubtitleSearch = true
		scheduleAutoHide()
		if subtitleSearchStatus == "idle" || subtitleSearchStatus == "error" {
			requestSubtitleSearch(language: subtitleSearchLanguage)
		}
	}

	#if os(tvOS)
	/// Close the TV panel and hand the remote back to the chrome — the panel
	/// opens with the chrome hidden, so plain dismissal would leave the user
	/// staring at bare video after an explicit "back out of this" press.
	func closeSubtitleSearch() {
		showSubtitleSearch = false
		showControls()
	}
	#endif

	func requestSubtitleSearch(language: String) {
		// No language switches mid-download — the search answer would clear
		// the downloading state and re-enable the rows under an in-flight
		// download.
		guard downloadingResultId == nil else { return }
		subtitleSearchLanguage = language
		subtitleSearchStatus = "searching"
		subtitleSearchResults = []
		subtitleSearchError = nil
		emit?("onSubtitleSearchRequested", ["language": language])
	}

	func downloadSubtitleResult(_ result: SubtitleSearchResultRecord) {
		// One download at a time — the flow ends in a stream swap or a pushed
		// terminal state either way.
		guard downloadingResultId == nil else { return }
		haptic()
		downloadingResultId = result.id
		subtitleSearchStatus = "downloading"
		emit?("onSubtitleDownloadRequested", [
			"resultId": result.id,
			"positionSec": displayPosition,
		])
	}

	/// JS pushes search/download progress; "applied" closes the sheet and
	/// resets so the next open searches fresh (the track list changed).
	func updateSubtitleSearch(_ state: SubtitleSearchStateRecord) {
		subtitleSearchError = state.errorMessage
		if state.status != "downloading" {
			downloadingResultId = nil
		}
		if state.status == "applied" {
			showSubtitleSearch = false
			subtitleSearchStatus = "idle"
			subtitleSearchResults = []
		} else {
			subtitleSearchStatus = state.status
			subtitleSearchResults = state.results
		}
	}

	private func setSelected(index: Int, in menu: inout [TrackMenuItemRecord]) {
		// Expo's @Field wrapper is a class, so mutating `selected` changes a
		// shared box without changing the struct — @Published can't see it.
		// Announce the change manually; JS pushes authoritative menus right
		// after anyway (updateTrackMenus).
		objectWillChange.send()
		for i in menu.indices {
			menu[i].selected = menu[i].jellyfinIndex == index
		}
	}

	/// Whether the speed menu is offered. The engine has to allow it, a group
	/// plays at one speed, and a live stream plays as it airs: faster drains
	/// what is buffered.
	var canChangeSpeed: Bool { capabilities.speed && !isSyncPlayActive && !isLive }

	func setSpeed(_ newSpeed: Double) {
		// An engine that cannot change speed gets none, whoever asks. A refusal
		// is not told to JS: the speed the viewer saved stays theirs.
		guard canChangeSpeed else { return }
		// A deliberate speed choice (menu / remote) wins over a transient hold.
		isHoldSpeedActive = false
		speedBeforeHold = nil
		speed = newSpeed
		engine?.setSpeed(speed: newSpeed)
		emit?("onSpeedChange", ["speed": newSpeed])
		scheduleAutoHide()
	}

	// MARK: Press-and-hold 2×

	/// The held rate as it appears in the feedback pill, trimming a trailing
	/// zero so 2.0 reads "2×" and 1.5 reads "1.5×".
	var holdSpeedLabel: String {
		let trimmed = holdToSpeedRate.truncatingRemainder(dividingBy: 1) == 0
			? String(Int(holdToSpeedRate))
			: String(holdToSpeedRate)
		return "\(trimmed)×"
	}

	/// YouTube-style hold-to-speed: engages on a long press over empty video
	/// area, releases back to the pre-hold speed. Deliberately does NOT emit
	/// onSpeedChange — the transient rate must never be persisted as the
	/// user's speed preference.
	func beginHoldSpeed() {
		guard canChangeSpeed else { return }
		guard holdToSpeedEnabled, holdToSpeedRate > 0, !isHoldSpeedActive,
			isPlaying, !controlsLocked, !showStillWatching, errorMessage == nil
		else { return }
		speedBeforeHold = speed
		isHoldSpeedActive = true
		haptic()
		speed = holdToSpeedRate
		engine?.setSpeed(speed: holdToSpeedRate)
	}

	func endHoldSpeed() {
		guard isHoldSpeedActive else { return }
		isHoldSpeedActive = false
		let restore = speedBeforeHold ?? 1.0
		speedBeforeHold = nil
		speed = restore
		engine?.setSpeed(speed: restore)
	}

	/// Bitrate change always re-negotiates the stream in JS — no optimistic
	/// checkmark; the fresh config carries the new selection.
	func selectQuality(_ item: TrackMenuItemRecord) {
		emit?("onQualitySelected", [
			"bitrateValue": item.jellyfinIndex,
			"positionSec": displayPosition,
		])
		scheduleAutoHide()
	}

	/// Applies live on the engine and notifies JS, which persists the global
	/// subtitleSize setting (mirror of the JS in-player subtitle scale).
	func setSubtitleScale(_ scale: Double) {
		guard !subtitleScaleLocked else { return }
		subtitleScale = min(max((scale * 10).rounded() / 10, 0.1), 3)
		applySubtitleScale()
		emit?("onSubtitleScaleChange", ["scale": subtitleScale])
		scheduleAutoHide()
	}

	// MARK: Segments / episodes

	func skipActiveSegment() {
		guard let segment = activeSegment else { return }
		haptic()
		skip(segment, automatic: false)
	}

	/// Localized pill label for a segment type, e.g. "Skip intro".
	func skipLabel(for type: String) -> String {
		segmentSkipLabel(for: type) { str($0, $1) }
	}

	/// "… skipped" notice for a segment type. Whole sentences rather than a
	/// template: the agreement follows the noun, so only the translator can
	/// write them.
	private func skippedNotice(for type: String) -> String {
		switch type {
		case "Outro": return str("segmentSkippedOutro", "Credits skipped")
		case "Recap": return str("segmentSkippedRecap", "Recap skipped")
		case "Commercial": return str("segmentSkippedCommercial", "Commercial skipped")
		case "Preview": return str("segmentSkippedPreview", "Preview skipped")
		default: return str("segmentSkippedIntro", "Intro skipped")
		}
	}

	private func skip(_ segment: MediaSegmentRecord, automatic: Bool) {
		// Do NOT cancel the countdown for an outro skip. Seeking lands short of
		// the file end so the natural EOF flow can still autoplay the next
		// episode; canceling sets countdownCanceled and makes engineDidReachEnd
		// fall through to a dismiss instead. The EOF emit below is guarded by
		// countdownFired, so the short countdown that arms over the final
		// seconds cannot fire a duplicate.

		// The reported end of an outro sometimes overshoots the file. Land two
		// seconds short so the natural end-of-video flow still runs, and do
		// nothing at all when that target is already behind the playhead, which
		// would otherwise rewind (JS parity: useSegmentSkipper).
		var target = segment.endSec
		if segment.type == "Outro", duration > 0, target >= duration {
			target = max(0, duration - 2)
			if target <= displayPosition { return }
		}

		seek(to: target)

		if automatic {
			showSkippedNotice(for: segment.type)
		}
	}

	private func showSkippedNotice(for type: String) {
		showNotice(skippedNotice(for: type))
	}

	/// Transient one-line explanation, on the same surface as the "… skipped"
	/// notice. Pushed from JS for anything the coordinator decides, such as the
	/// automatic subtitles switching on while muted.
	func showNotice(_ text: String) {
		skippedSegmentNotice = text
		noticeDismissTask?.cancel()
		noticeDismissTask = Task { @MainActor [weak self] in
			try? await Task.sleep(nanoseconds: 3_000_000_000)
			guard !Task.isCancelled else { return }
			self?.skippedSegmentNotice = nil
		}
	}

	func playNextEpisode() {
		if isSyncPlayActive { syncPlayAction("next"); return }
		disarmCountdownForEpisodeChange()
		emit?("onNextEpisodeRequested", [
			"reason": "userTap",
			"positionSec": displayPosition,
		])
	}

	/// Previous and next on a remote screen, from the episode list: the receiver's queue ends where the bounded list
	/// does. A list that is not a series has no episode list, and moves inside the receiver's queue.
	var remoteNeighbours: EpisodeNeighbours {
		if !episodeList.isEmpty {
			return EpisodeNeighbours.of(episodeList.map(\.itemId), currentId: episodeList.first(where: \.isCurrent)?.itemId)
		}
		guard let remote = engine as? RemoteEngine else { return EpisodeNeighbours(hasPrevious: false, hasNext: false) }
		let index = remote.playingIndex
		return EpisodeNeighbours(hasPrevious: index > 0, hasNext: index >= 0 && index < remote.queueItemIds.count - 1)
	}

	/// Restarts the episode on the engine past the first seconds or on the first one, else asks JS for the one before.
	func remotePrevious() {
		switch previousAction(positionSec: displayPosition, hasPrevious: remoteNeighbours.hasPrevious) {
		case .restart:
			seek(to: 0)
		case .previousItem:
			emit?("onPreviousEpisodeRequested", ["positionSec": displayPosition])
		}
	}

	/// JS sends the episode after the one the TV plays, with its own bounded list.
	func remoteNext() {
		emit?("onNextEpisodeRequested", ["reason": "userTap", "positionSec": displayPosition])
	}

	func playPreviousEpisode() {
		if isSyncPlayActive { syncPlayAction("previous"); return }
		disarmCountdownForEpisodeChange()
		emit?("onPreviousEpisodeRequested", [
			"positionSec": displayPosition,
		])
	}

	/// Sticky until the next load() — the countdown must not re-arm while
	/// the user keeps watching the credits they explicitly chose to watch.
	func cancelCountdown() {
		countdownCanceled = true
		cancelCountdownTask()
		countdownRemaining = nil
	}

	func selectEpisode(_ episode: EpisodeListItemRecord) {
		showEpisodeList = false
		guard !episode.isCurrent else { return }
		disarmCountdownForEpisodeChange()
		emit?("onEpisodeSelected", [
			"itemId": episode.itemId,
			"positionSec": displayPosition,
		])
	}

	// MARK: External display

	/// No PiP button while the display shows the video, as in the Apple TV app:
	/// picture in picture would take it off the display and leave it black.
	var showsPictureInPictureButton: Bool {
		capabilities.pictureInPicture && externalDisplay != .display
	}

	/// The display left while the user was away (another app, the lock screen):
	/// nobody sees the video, so it pauses. In a SyncPlay group this member steps
	/// out instead, as leaving the app without a display does, and the others play
	/// on; a second suspend from the background notification is a no-op in JS.
	func pauseForLostExternalDisplay() {
		guard !isTearingDown, let engine else { return }
		if isSyncPlayActive {
			withdrawFromSyncPlay()
		} else {
			engine.pause()
		}
	}

	/// The controls stay up while the display shows the video: the device is the
	/// remote then (ExternalDisplayPolicy.controlsChange).
	func setExternalDisplay(_ placement: ExternalDisplayPolicy.Placement) {
		guard placement != externalDisplay else { return }
		externalDisplay = placement
		if placement == .display { autoHideTask?.cancel() }
		switch ExternalDisplayPolicy.controlsChange(
			movingTo: placement, controlsLocked: controlsLocked, controlsVisible: controlsVisible)
		{
		case .reveal: controlsVisible = true
		case .autoHide: if !isTearingDown { scheduleAutoHide() }
		case .none: break
		}
	}

	// MARK: PiP / close

	func togglePictureInPicture() {
		guard let rendering else {
			Logger.shared.log("PiP: button pressed without a local engine", type: "Error")
			return
		}
		Logger.shared.log(
			"PiP: button pressed (active=\(rendering.isPictureInPictureActive()))", type: "Info")
		if rendering.isPictureInPictureActive() {
			rendering.stopPictureInPicture()
		} else {
			rendering.startPictureInPicture()
		}
		scheduleAutoHide()
	}

	func close() {
		haptic()
		onDismissRequested?(.closeButton)
	}

	func dismissError() {
		onDismissRequested?(.error)
	}

	// MARK: - Sleep timer

	/// Deliberately survives apply()/in-place swaps — falling asleep during
	/// next-episode autoplay is the main use case. The deadline is wall-clock,
	/// checked in 1s slices, so a stint suspended in the background fires on
	/// resume instead of drifting.
	func setSleepTimer(minutes: Int) {
		// Remote: a sleeping phone could not stop the TV, so the timer is not offered.
		guard !isSyncPlayActive, capabilities.sleepTimer else { return }
		haptic()
		sleepTimerTask?.cancel()
		sleepTimerMinutes = minutes
		sleepTimerEndDate = Date().addingTimeInterval(TimeInterval(minutes) * 60)
		sleepTimerTask = Task { [weak self] in
			while !Task.isCancelled {
				try? await Task.sleep(nanoseconds: 1_000_000_000)
				guard !Task.isCancelled, let self else { return }
				let fired: Bool = await MainActor.run {
					guard let end = self.sleepTimerEndDate else { return true }
					guard Date() >= end else { return false }
					self.sleepTimerMinutes = nil
					self.sleepTimerEndDate = nil
					self.sleepTimerTask = nil
					// Full dismissal (not just pause) so the idle timer
					// re-enables and the phone can auto-lock.
					self.onDismissRequested?(.programmatic)
					return true
				}
				if fired { return }
			}
		}
		scheduleAutoHide()
	}

	func cancelSleepTimer() {
		haptic()
		clearSleepTimer()
		scheduleAutoHide()
	}

	/// Without the feedback of a press: a group taking over clears it too.
	private func clearSleepTimer() {
		sleepTimerTask?.cancel()
		sleepTimerTask = nil
		sleepTimerEndDate = nil
		sleepTimerMinutes = nil
	}

	// MARK: - Teardown

	func willTeardown() {
		onScreenPeople.stop()
		unfollowCast?()
		unfollowCast = nil
		onOutputSheetRequested = nil
		cancelSyncPlayCommands()
		isTearingDown = true
		isHoldSpeedActive = false
		speedBeforeHold = nil
		autoHideTask?.cancel()
		cancelCountdownTask()
		sleepTimerTask?.cancel()
		volumeRevealTask?.cancel()
		brightnessRevealTask?.cancel()
		unlockRevealTask?.cancel()
		stopDisplayLink()
	}

	// MARK: - Countdown

	private func startCountdown(seconds: Double) {
		guard countdownTask == nil else { return }
		// Deliberately does NOT reveal the chrome — the card renders outside
		// the controlsVisible layer, so it shows on its own over clean video.
		countdownRemaining = seconds
		countdownTask = Task { [weak self] in
			while !Task.isCancelled {
				try? await Task.sleep(nanoseconds: 1_000_000_000)
				guard !Task.isCancelled, let self else { return }
				let done: Bool = await MainActor.run {
					guard let remaining = self.countdownRemaining else { return true }
					// Paused playback freezes the countdown: EOF (the real
					// episode switch) can't arrive while paused, so ticking on
					// would swap the episode out from under a paused screen.
					guard self.isPlaying else { return false }
					let next = remaining - 1
					if next <= 0 {
						self.countdownRemaining = nil
						// Clear the handle so a completed countdown doesn't
						// block startCountdown's already-running guard forever.
						self.countdownTask = nil
						self.countdownFired = true
						self.emit?("onNextEpisodeRequested", [
							"reason": "countdown",
							"positionSec": self.displayPosition,
						])
						return true
					}
					self.countdownRemaining = next
					return false
				}
				if done { break }
			}
		}
	}

	private func cancelCountdownTask() {
		countdownTask?.cancel()
		countdownTask = nil
	}

	/// An episode change was explicitly requested — stop any running countdown
	/// and keep the auto-advance disarmed until the next item's config applies,
	/// so a countdown firing mid-swap can't override the user's choice.
	private func disarmCountdownForEpisodeChange() {
		countdownFired = true
		cancelCountdownTask()
		countdownRemaining = nil
	}

	// MARK: - Segment tracking

	private func updateActiveSegment(for currentPosition: Double) {
		let active = segments.first { currentPosition >= $0.startSec && currentPosition < $0.endSec }

		if active?.type != activeSegment?.type || active?.startSec != activeSegment?.startSec {
			activeSegment = active
		}

		// Auto-skip, mirroring the JS driver: one segment at a time, once per
		// segment, and only once playback has been stable for a moment AND the
		// renderer reports it can seek, so the seek lands on a timeline the
		// source can actually serve — a transcode can still be catching up when
		// the fixed delay alone would already have elapsed.
		if isPlaying, isReadyToSeek, !isBuffering, !isScrubbing {
			if autoSkipStableSince == nil { autoSkipStableSince = Date() }
		} else {
			autoSkipStableSince = nil
		}
		let autoSkipArmed = autoSkipStableSince.map {
			Date().timeIntervalSince($0) >= 1.5
		} ?? false

		if !isSyncPlayActive, autoSkipArmed, let active, active.skipMode == "auto" {
			let id = "\(active.type):\(active.startSec)-\(active.endSec)"
			if !autoSkippedSegmentIds.contains(id) {
				autoSkippedSegmentIds.insert(id)
				skip(active, automatic: true)
				return
			}
		}

		// Only credits that run to (within 5s of) the video end auto-arm the
		// countdown — auto-advancing out of credits with a mid/post-credits
		// scene after them would skip content (JS parity: useCreditSkipper's
		// hasContentAfterCredits gate). The Skip Credits pill stays available
		// in that case instead.
		var inFinalCredits = false
		if let active, active.type == "Outro", duration > 0 {
			inFinalCredits = duration - active.endSec <= 5
		}
		// Items without credits markers still get the countdown near the end
		// (JS parity: remainingTime < countdown length arms it too).
		var nearEnd = false
		// A remote target moves on by itself: no countdown on the phone.
		guard !isSyncPlayActive, capabilities.nextEpisodeCountdown else { return }
		if let next = nextEpisode, next.countdownSeconds > 0, duration > 0 {
			nearEnd = currentPosition > 0 && duration - currentPosition <= next.countdownSeconds
		}

		if inFinalCredits || nearEnd,
		   let next = nextEpisode, next.countdownSeconds > 0,
		   !countdownCanceled, !countdownFired,
		   countdownRemaining == nil, countdownTask == nil {
			// Never count longer than the video has left: the nearEnd case
			// arms with <= countdownSeconds of video remaining and EOF
			// advances the episode regardless, so an uncapped timer would
			// visibly lag the actual switch. In-credits arming keeps the full
			// configured countdown (the advance intentionally cuts credits
			// short there).
			let remaining = max(1, duration - currentPosition)
			startCountdown(seconds: min(next.countdownSeconds, remaining))
		}

		// Keep a running countdown honest against playback (1Hz quantization,
		// timer drift, speed changes): it must reach 0 no later than the
		// video ends, because EOF is what actually triggers the switch.
		if let counting = countdownRemaining, duration > 0 {
			let remaining = max(0, duration - currentPosition)
			if remaining < counting {
				countdownRemaining = remaining
			}
		}

		// Leaving the countdown window (e.g. the user seeked back) tears the
		// card down; a user cancel stays sticky via countdownCanceled.
		if !inFinalCredits, !nearEnd, countdownRemaining != nil {
			cancelCountdownTask()
			countdownRemaining = nil
		}
	}

	// MARK: - Display-position interpolation

	private func updateDisplayLinkState() {
		if isPlaying && !isTearingDown {
			startDisplayLink()
		} else {
			stopDisplayLink()
		}
	}

	private func startDisplayLink() {
		guard displayLink == nil else { return }
		let link = CADisplayLink(target: self, selector: #selector(displayLinkTick))
		link.preferredFrameRateRange = CAFrameRateRange(minimum: 10, maximum: 30, preferred: 30)
		link.add(to: .main, forMode: .common)
		displayLink = link
		lastTickTimestamp = CACurrentMediaTime()
	}

	private func stopDisplayLink() {
		displayLink?.invalidate()
		displayLink = nil
	}

	@objc private func displayLinkTick() {
		// Always advance the timestamp, even while gated — otherwise the whole
		// gated span lands in one elapsed the moment the gate opens.
		let now = CACurrentMediaTime()
		let elapsed = now - lastTickTimestamp
		lastTickTimestamp = now
		// Stand still while the stream is loading or rebuffering: the video
		// clock isn't advancing, so interpolating here just drifts ahead and
		// snaps back on the next authoritative tick.
		guard isPlaying, !isScrubbing, !isBuffering, hasAuthoritativePosition else { return }
		var next = displayPosition + elapsed * speed
		if duration > 0 {
			next = min(next, duration)
		}
		displayPosition = next
	}
}

// MARK: - PlayerEngineDelegate

extension PlayerViewModel: PlayerEngineDelegate {
	func engine(_ engine: TransportEngine, didLoad config: VideoLoadConfig) {
		// Mute rides along: it is a device/session state, not a stream one, so
		// JS has no other way to learn it for a player opened while already
		// muted — no transition happens, so no onMuteStateChanged fires. The
		// play state rides along for the same reason: a stream swapped in while
		// the player plays never pauses or resumes.
		emit?("onLoad", [
			"url": config.requestedURL ?? config.url.absoluteString,
			"muted": isMuted,
			"isPlaying": engine.intendedPlayState,
		])
	}

	func engine(_ engine: TransportEngine, didUpdateProgress position: Double, duration: Double, cacheSeconds: Double) {
		guard !isTearingDown else { return }
		hasAuthoritativePosition = true
		self.position = position
		// This callback is 1Hz and duration is @Published — only assign on a
		// real change, or every observer re-renders once per second (which
		// grays out any open menu, see PlaybackTimeModel).
		// mpv gives as a live stream's duration how far it has read, which
		// grows with every tick. A live stream has no length: it keeps the 0
		// of an unknown one, which also keeps every bar and drag off it.
		let length = isLive ? 0 : duration
		if self.duration != length {
			self.duration = length
		}
		self.cacheSeconds = cacheSeconds
		if !isScrubbing {
			// Snap the interpolated position on every authoritative tick.
			displayPosition = position
			lastTickTimestamp = CACurrentMediaTime()
		}

		var payload: [String: Any] = [
			"position": position,
			"duration": length,
			"progress": length > 0 ? position / length : 0,
			"cacheSeconds": cacheSeconds,
		]
		if pendingSeekReport && pendingSeekTarget.map({ abs(position - $0) <= 0.5 }) != false {
			pendingSeekReport = false
			pendingSeekTarget = nil
			payload["didSeek"] = true
		}
		emit?("onProgress", payload)
		// After the emit: an auto-skip fired from here seeks, and its tick has
		// to follow this one, or this pre-skip position consumes the skip's
		// seek report and the tick that lands at the segment end goes
		// unreported until the next interval.
		updateActiveSegment(for: position)
	}

	func engine(_ engine: TransportEngine, requestsSeekTo target: Double) {
		guard !isTearingDown else { return }
		seek(to: target)
	}

	func engine(_ engine: TransportEngine, requestsSeekBy offset: Double) {
		guard !isTearingDown else { return }
		if isSyncPlayActive, rendering?.isPictureInPictureActive() == true {
			// The pause AVKit sent just ahead of this skip is still held.
			pendingPipPause?.cancel()
			pendingPipPause = nil
			pipSkipBracket.skipped(at: Date().timeIntervalSinceReferenceDate)
		}
		seek(to: position + offset)
	}

	func engine(_ engine: TransportEngine, requestsPlaying playing: Bool) {
		guard !isTearingDown else { return }
		pendingPipPause?.cancel()
		pendingPipPause = nil
		guard isSyncPlayActive else {
			if playing { engine.play() } else { engine.pause() }
			return
		}
		#if os(iOS)
		if rendering?.isPictureInPictureActive() == true,
			pipSkipBracket.covers(Date().timeIntervalSinceReferenceDate) {
			return
		}
		// AVKit pauses the player when the PiP window is closed, just before
		// it stops PiP. Forwarded at once, that pause would stop the whole
		// group because one member closed a window. Hold it for a moment: if
		// PiP is on its way out by then, the stop handler leaves the group
		// instead and the others play on.
		if !playing, rendering?.isPictureInPictureActive() == true {
			let pause = DispatchWorkItem { [weak self] in
				guard let self, let pip = self.rendering else { return }
				self.pendingPipPause = nil
				if pip.isPictureInPictureStopping || !pip.isPictureInPictureActive() { return }
				self.syncPlayAction("pause")
			}
			pendingPipPause = pause
			DispatchQueue.main.asyncAfter(deadline: .now() + Self.pipPauseHold, execute: pause)
			return
		}
		#endif
		syncPlayAction(playing ? "play" : "pause")
	}

	func engine(_ engine: TransportEngine, didChangePause isPaused: Bool) {
		guard !isTearingDown else { return }
		isPlaying = !isPaused
		updateDisplayLinkState()
		if isPaused, isSyncPlayActive, syncPlayExpectsPlaying {
			// Nothing in the group asked for this pause: an audio interruption,
			// headphones that disconnected, mpv losing its output. The others
			// would play on without this device, so the pause becomes theirs.
			syncPlayExpectsPlaying = false
			syncPlayAction("pause")
		}
		if isPaused {
			// Paused: keep the controls up.
			showControls()
			onScreenPeople.lookNow()
			autoHideTask?.cancel()
		} else {
			scheduleAutoHide()
		}
		emit?("onPlaybackStateChange", [
			"isPaused": isPaused,
			"isPlaying": !isPaused,
		])
	}

	func engine(_ engine: TransportEngine, didChangeLoading isLoading: Bool) {
		guard !isTearingDown else { return }
		isBuffering = isLoading
		emit?("onPlaybackStateChange", ["isLoading": isLoading])
	}

	func engine(_ engine: TransportEngine, didBecomeReadyToSeek ready: Bool) {
		guard !isTearingDown else { return }
		isReadyToSeek = ready
		emit?("onPlaybackStateChange", ["isReadyToSeek": ready])
	}

	func engine(_ engine: TransportEngine, didBecomeTracksReady ready: Bool) {
		guard !isTearingDown else { return }
		emit?("onTracksReady", [:])
	}

	func engine(_ engine: TransportEngine, didChangePictureInPicture isActive: Bool) {
		guard !isTearingDown else { return }
		let windowWasOpen = isPipActive
		isPipActive = isActive
		emit?("onPictureInPictureChange", ["isActive": isActive])
		#if os(iOS)
		// A closed or failed window leaves nobody to follow the group in the
		// background. Suspend before dismissal so the app can rejoin on return.
		let isRestore = rendering?.pictureInPictureStopIsRestore == true
		let suspended = !isActive && isSyncPlayActive && (!windowWasOpen || !isRestore)
			&& UIApplication.shared.applicationState == .background
		if suspended { withdrawFromSyncPlay() }
		onPictureInPictureChanged?(isActive, isRestore, suspended)
		#endif
	}

	#if os(iOS)
	func engine(_ engine: TransportEngine, willStartPictureInPicture isRequested: Bool) {
		guard !isTearingDown else { return }
		onPictureInPictureWillStart?(isRequested)
	}

	func engine(_ engine: TransportEngine, needsScreen completion: @escaping (Bool) -> Void) {
		// A player that closes has no screen to show: its window just goes.
		guard !isTearingDown, let onScreenNeeded else { return completion(true) }
		onScreenNeeded(completion)
	}
	#endif

	func engine(_ engine: TransportEngine, didFailWithError message: String) {
		guard !isTearingDown else { return }
		// Same keep-awake hole as the still-watching card: the error overlay
		// waits for a tap that may never come, and mpv doesn't reliably flip
		// pause on a fatal error — release the idle timer by hand.
		isPlaying = false
		updateDisplayLinkState()
		// The renderer's own text is in English, for JS and the log.
		errorMessage = message == MpvLoadFailure.message ? str("playbackFailed", message) : message
		showControls()
		autoHideTask?.cancel()
		emit?("onError", ["error": message])
	}

	func engine(_ engine: TransportEngine, didDetectHDRMode mode: HDRMode, fps: Double) {
		// tvOS applies AVDisplayCriteria via the view controller; no-op on iOS.
		onHDRModeDetected?(mode, fps)
	}

	func engineDidReachEnd(_ engine: TransportEngine) {
		guard !isTearingDown else { return }
		if isSyncPlayActive {
			// mpv still counts as playing at the end of the file. Without the
			// pause the button shows Play while a press sends the group Pause.
			syncPlayExpectsPlaying = false
			engine.pause()
			isPlaying = false
			updateDisplayLinkState()
			syncPlayAction("ended")
			return
		}
		// What follows a remote end is the remote screen's to decide, from the state of the TV (RemoteScreenModel).
		guard capabilities.nextEpisodeCountdown else { return }
		// A canceled countdown is a deliberate "let me watch to the end" —
		// EOF must not auto-advance past it.
		if let next = nextEpisode, capabilities.nextEpisodeCountdown, next.countdownSeconds > 0, !countdownCanceled {
			// Idempotent: an outro skip lets a short countdown arm over the
			// final seconds, so its tick may already have fired this request.
			// Emit once, but stay in this branch either way so a fired
			// countdown never falls through to the dismiss below.
			if !countdownFired {
				countdownFired = true
				cancelCountdownTask()
				countdownRemaining = nil
				emit?("onNextEpisodeRequested", [
					"reason": "countdown",
					"positionSec": displayPosition,
				])
			}
		} else if nextEpisode?.stillWatchingRequired == true, capabilities.nextEpisodeCountdown {
			// Autoplay episode cap reached: ask instead of advancing. The
			// video sits on its last frame under the card.
			// mpv never flips its pause property at EOF (no keep-open), so
			// isPlaying must drop here by hand — the VC's keep-awake sink
			// releases the idle timer and the display link stops while the
			// card waits, letting the phone lock on a sleeping viewer.
			isPlaying = false
			updateDisplayLinkState()
			showStillWatching = true
		} else {
			emit?("onPlaybackEnded", ["positionSec": displayPosition])
			onDismissRequested?(.playbackEnded)
		}
	}
}

// The Cast button's glyph follows the receiver's connection.
extension PlayerViewModel: RemoteTargetListener {
	func remoteTargetDidChange(_ snapshot: RemoteTargetSnapshot) {
		// Only a new phase: a volume change republishes the snapshot, and a rebuild under an open Menu greys it out.
		if castPhase != snapshot.phase { castPhase = snapshot.phase }
	}

	func remoteTargetDevicesDidChange(_ devices: [TargetDevice]) {}
}
