#if os(iOS)
import Combine
import ExpoModulesCore
import UIKit

/// What the remote screen holds beside the shared view model: its colors, from the artwork's tint, the TV's
/// name, and what the TV does. Twin: RemoteScreenState in RemotePlayerSession.kt.
final class RemoteScreenState: ObservableObject {
	@Published var colors = RemoteColors.of(top: nil, bottom: nil, accent: nil)
	/// What the TV does, as the holder last published it.
	@Published var snapshot = RemotePlaybackSnapshot.none
	/// The TV held this screen's item at some point (RemoteScreenModel.sawPlayback).
	@Published var sawPlayback = false
	@Published var targetName: String?
	/// The TV plays media our server does not know: the reduced player.
	@Published var reduced = false
	/// Where the screen stands, and whether closing it asks for the panel back (PlayerScreenStand).
	@Published var place = PlayerScreenPlace.fullScreen
	var closesToPanel = false
	/// The panel's full screen button; the session sets it.
	var askFullScreen: () -> Void = {}
	/// What JS said of a send that failed; the engine's own error shows when there is none.
	@Published var failure: RemoteFailure?
	/// The TV's level while it shows after a change (VolumeIndicatorModel); nil when hidden.
	@Published var volumeIndicator: VolumeIndicator?
	/// What the audio session shows, when the screen is its own (AudioPlayerSession); nil over a TV's video.
	@Published var audio: AudioScreenContent?
	/// The audio screen's timer. Its label alone follows it: a screen drawn again each second would grey out an open
	/// menu (see PlaybackTimeModel).
	let audioTimerLabel = AudioTimerLabel()
	/// A press on one of the audio screen's own buttons, as JS's AudioPlayerAction; the audio session sets it.
	var sendAudio: ([String: Any]) -> Void = { _ in }
	/// The audio screen's list panel; empty over a TV's video.
	@Published private(set) var audioList = PlayerListPanelModel()
	/// The moves asked so far: only the last one's row goes back when nobody answers.
	private var listMoves = 0

	/// What JS published of the list. The same one again, as each second of the timer sends it, is no answer to a drag.
	func publishList(_ list: PlayerList?) {
		if audioList.list != list { audioList.apply(list) }
	}

	/// A gesture in the list panel: shown and sent only when it asks something, as most rows coming on screen do not.
	func askList(_ gesture: (inout PlayerListPanelModel) -> PlayerListAction?) {
		var next = audioList
		guard let action = gesture(&next) else { return }
		audioList = next
		sendAudio(action.body)
	}

	func moveListRow(from: Int, to: Int) {
		listMoves += 1
		let asked = listMoves
		askList { $0.move(from: from, to: to) }
		_ = mainQueueSchedule(PlayerConstants.listMoveResetMs) { [weak self] in
			guard let self, asked == self.listMoves, self.audioList.rows != self.audioList.list?.rows else { return }
			self.audioList.dropDraggedOrder()
		}
	}

	/// A line chosen in one of the audio screen's menus.
	func pickMenuLine(_ id: String) { sendAudio(["type": "menu", "id": id]) }
	/// The screen's Play here button; the session sets it.
	var playHere: () -> Void = {}
	/// The remote control panel is up.
	@Published var showsControls = false
	/// A press on it; the session sets it.
	var control: (PlayOnAction) -> Void = { _ in }
	/// Continue on the next episode's card; the session sets it.
	var continueNextUp: () -> Void = {}

	/// A TV plays: always, for a video; the audio session can play on this device.
	var playsOnTarget: Bool { audio == nil || audio?.outputName != nil }

	private let viewModel: PlayerViewModel

	init(viewModel: PlayerViewModel) {
		self.viewModel = viewModel
	}

	/// What the screen shows of the TV, from the snapshot, the next episode, the engine's error and the config's
	/// `reduced`; a view that observes this state and the view model follows them all. The audio screen has its own.
	var model: RemoteScreenModel {
		audio?.screenModel ?? RemoteScreenModel.of(
			snapshot, targetName: targetName, hasNext: viewModel.nextEpisode != nil, reduced: reduced,
			failure: failure?.message ?? viewModel.errorMessage, canPlayHere: failure?.canPlayHere == true,
			sawPlayback: sawPlayback
		)
	}
}

/// The time left under the audio screen's moon; nil when no timer runs.
final class AudioTimerLabel: ObservableObject {
	@Published var text: String?
	/// What VoiceOver says of it, in minutes: a text that changes each second is read again each second.
	@Published var spoken: String?
}

/// A failed send as the remote screen says it.
struct RemoteFailure: Equatable {
	let message: String
	let canPlayHere: Bool
}

/// The native chrome over a remote engine, with no surface: a remote control for what the TV plays. It
/// leaves the phone alone (status bar shown, the phone sleeps and turns as usual), and holds no Now Playing
/// entry, no volume or brightness control and no picture in picture. It borrows the engine of the holder,
/// which stays its delegate and relays its calls; closing it hands the engine back and sends nothing to the
/// TV. The state the holder publishes decides what the screen shows and when it closes (RemoteScreenModel).
/// Every event it emits is marked remote.
final class RemotePlayerSession: PresentedPlayer {
	let viewModel: PlayerViewModel
	let screen: RemoteScreenState
	let acceptsJsTransport = false

	private let playback: RemotePlayback
	private let emit: (String, [String: Any]) -> Void
	private let onTornDown: () -> Void
	private let presenterProvider: () -> UIViewController?
	private var viewController: RemotePlayerViewController?
	private let stand = PlayerScreenStand()
	private var closed = false
	private var failureMarks = RemoteFailureMarks()
	private var unfollowPlayback: (() -> Void)?
	private var unfollowVolume: (() -> Void)?
	private var volumeWatch: VolumeWatch?
	private var openedSheet = false

	init(
		playback: RemotePlayback = .shared,
		emit: @escaping (String, [String: Any]) -> Void,
		onTornDown: @escaping () -> Void,
		presenterProvider: @escaping () -> UIViewController? = { nil }
	) {
		let viewModel = PlayerViewModel()
		self.viewModel = viewModel
		screen = RemoteScreenState(viewModel: viewModel)
		self.playback = playback
		self.emit = emit
		self.onTornDown = onTornDown
		self.presenterProvider = presenterProvider

		viewModel.emit = { [weak self] name, body in
			// JS's failure for this error carries the mark back: a late one stays away.
			var marked = body
			if name == "onError", let self { marked["failureMark"] = self.failureMarks.current }
			emit(name, markRemote(marked))
		}
		viewModel.onDismissRequested = { [weak self] reason in
			// A drag can end while the screen slides away.
			guard let self, !self.closed else { return }
			if let place = PlayerPanelFrame.closeAsks(reason: reason.rawValue, closesToPanel: self.screen.closesToPanel) {
				emit("onPlaceRequested", markRemote(["place": place.rawValue]))
			} else {
				self.dismiss(reason: reason)
			}
		}
		screen.askFullScreen = { [weak self, weak viewModel] in
			guard let self, !self.closed else { return }
			viewModel?.haptic()
			emit("onPlaceRequested", markRemote(["place": PlayerScreenPlace.fullScreen.rawValue]))
		}
		screen.playHere = { [weak self] in self?.playHere() }
		screen.control = { [weak self] action in
			guard let self, !self.closed else { return }
			self.viewModel.haptic()
			(self.playback.engine as? PlayOnEngine)?.press(action)
		}
		screen.continueNextUp = { [weak self] in self?.continueNextUp() }
	}

	/// `onPresented` runs once the screen is up; the module resolves its promise there, the debug probe logs.
	func present(config: RemotePlayerConfigRecord, onPresented: @escaping () -> Void) throws {
		guard let engine = playback.engine else { throw NoRemoteEngineException() }
		// Opened from the app's Cast sheet: the sheet goes first, as for the local player, so the screen is
		// presented from what lies under it and never goes down with it.
		#if !targetEnvironment(macCatalyst)
		OutputPickerPresenter.shared.dismissForPlayer()
		#endif
		viewModel.engine = engine
		viewModel.apply(config: config.toPresentConfig())
		// The TV button says the session's state to VoiceOver; willTeardown stops following it.
		viewModel.followCast()
		#if !targetEnvironment(macCatalyst)
		// It opens the Cast sheet over the screen, for Stop and the volume; Continue here is Play here, and Remote
		// is this screen already.
		viewModel.onOutputSheetRequested = { [weak self, weak viewModel] anchor in
			guard let viewModel else { return }
			self?.openedSheet = true
			let sheet = OutputPickerPresenter.shared
			sheet.strings = OutputPickerStrings(viewModel.outputPickerStrings)
			sheet.present(anchor: anchor, playingHere: nil, onPlayHere: self?.playsHere()) {}
		}
		#endif
		if let tint = config.tint { updateTint(tint) }
		screen.targetName = config.targetName
		screen.reduced = config.reduced

		// After apply(), which starts the view model at the config's position: the screen opens on the TV's. The
		// holder started the engine with the session and stays its delegate.
		_ = playback.attachScreen(viewModel)
		let opening = playback.snapshot
		screen.sawPlayback = RemoteScreenModel.sawPlaybackAtOpen(
			opening, itemId: config.metadata?.itemId, reduced: config.reduced
		)
		screen.snapshot = opening

		let vc = RemotePlayerViewController(viewModel: viewModel, screen: screen)
		viewController = vc
		let place = PlayerScreenPlace(rawValue: config.place) ?? .fullScreen
		screen.place = place
		screen.closesToPanel = config.closesToPanel

		// Followed once the screen is up: a close decided during the presentation would dismiss what is not
		// presented yet. The first follow catches up with what the holder published meanwhile.
		try stand.present(vc, place: place, from: presenterProvider()) { [weak self] in
			onPresented()
			guard let self, !self.closed else { return }
			self.unfollowPlayback = self.playback.addListener { [weak self] in self?.follow($0) }
			self.follow(self.playback.snapshot)
			// The first state may have closed the screen: nothing to follow while it goes.
			guard !self.closed else { return }
			self.followVolume()
		}
	}

	// The TV's level for a moment after it changes; the hub publishes on the main thread. The volume buttons reach
	// the TV through the Cast SDK and show nothing on the iPhone: this is their only trace.
	private func followVolume() {
		let screen = self.screen
		let model = VolumeIndicatorModel(
			schedule: { delay, action in
				let work = DispatchWorkItem(block: action)
				DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
				return { work.cancel() }
			},
			show: { screen.volumeIndicator = $0 }
		)
		let watch = VolumeWatch(model: model)
		watch.remoteTargetDidChange(RemoteTargetHub.shared.snapshot)
		volumeWatch = watch
		unfollowVolume = RemoteTargetHub.shared.addListener(watch)
	}

	// The holder publishes on the main thread. The film over with nothing after it, a stop from the TV, or the
	// connection over: the screen closes, an end of playback reported first as the local player does.
	private func follow(_ snapshot: RemotePlaybackSnapshot) {
		guard !closed else { return }
		// A failure goes once the TV loads or plays again.
		let clears = RemoteScreenModel.failureClears(from: screen.snapshot.phase, to: snapshot.phase)
		screen.sawPlayback = RemoteScreenModel.sawPlayback(
			before: screen.sawPlayback, itemId: viewModel.metadata?.itemId, snapshot: snapshot, reduced: screen.reduced
		)
		screen.snapshot = snapshot
		if clears { clearFailure() }
		guard let close = screen.model.closes else { return }
		switch close {
		case .playbackEnded:
			emit("onPlaybackEnded", markRemote(["positionSec": viewModel.position]))
			dismiss(reason: .playbackEnded)
		case .remoteEnded:
			dismiss(reason: .remoteEnded)
		case .remoteStopped:
			dismiss(reason: .remoteStopped)
		}
	}

	/// The artwork's colors, once JS has them; the screen fades to them (remoteTintFadeMs).
	func updateTint(_ tint: RemoteTintRecord) {
		screen.colors = RemoteColors.of(top: tint.top, bottom: tint.bottom, accent: tint.accent)
	}

	/// A new config for the open screen, in place: another item sent, the TV's name, the tracks, the tint. The
	/// whole config is replaced and the failure goes; the screen stays on where the TV is. False when none is open.
	func update(config: RemotePlayerConfigRecord) -> Bool {
		guard viewController != nil, !closed else { return false }
		viewModel.apply(config: config.toPresentConfig())
		screen.targetName = config.targetName
		screen.reduced = config.reduced
		#if !targetEnvironment(macCatalyst)
		if openedSheet { OutputPickerPresenter.shared.replacePlayHere(playsHere()) }
		#endif
		screen.colors = RemoteColors.of(top: config.tint?.top, bottom: config.tint?.bottom, accent: config.tint?.accent)
		// Another item: an end the TV reports before it holds it is the item before's. The item the TV plays
		// already (JS followed it through its list) ends this screen.
		screen.sawPlayback = RemoteScreenModel.sawPlaybackOnUpdate(
			itemId: config.metadata?.itemId, snapshot: screen.snapshot, reduced: config.reduced
		)
		clearFailure()
		// apply() starts the view model at the config's position: the TV's state again, as present() does.
		_ = playback.attachScreen(viewModel)
		updatePlace(config.place, closesToPanel: config.closesToPanel)
		return true
	}

	/// The screen goes where JS wants it, still open. On its own as well as in a config, which clears a failure shown.
	func updatePlace(_ place: String, closesToPanel: Bool) {
		guard let viewController, !closed else { return }
		let place = PlayerScreenPlace(rawValue: place) ?? .fullScreen
		screen.closesToPanel = closesToPanel
		if screen.place != place { screen.place = place }
		stand.move(viewController, to: place)
	}

	/// What JS says of a send that failed, shown with Play here when it offers it; nil takes it away.
	func showFailure(_ failure: RemotePlayerFailureRecord?) {
		guard let failure else {
			clearFailure()
			return
		}
		guard failureMarks.accepts(failure.mark) else { return }
		screen.failure = RemoteFailure(message: failure.message, canPlayHere: failure.canPlayHere)
	}

	// The reduced player holds no play to go on with: no Continue here in its sheet, as no Play here.
	private func playsHere() -> (() -> Void)? {
		screen.reduced ? nil : { [weak self] in self?.playHere() }
	}

	// Play here: JS plays on the phone from the TV's position, and closes this screen first.
	private func playHere() {
		guard !closed else { return }
		emit("onPlayHereRequested", markRemote(["positionSec": viewModel.position]))
	}

	// Continue on the next episode's card: JS sends what comes after the list the TV got.
	private func continueNextUp() {
		guard !closed else { return }
		emit("onNextEpisodeRequested", markRemote(["reason": "nextUp", "positionSec": viewModel.position]))
	}

	// Both failures go: the one JS said, and the engine's own error. JS's word of an error from before is late now.
	private func clearFailure() {
		failureMarks.cleared()
		screen.failure = nil
		viewModel.errorMessage = nil
	}

	/// Emits onDismiss, slides the screen away, then hands the engine back to the holder: never stop() nor
	/// shutdown(), which the holder decides. The module forgets the session only once the screen is gone, as it
	/// does the local player's (learned fact native-player-presented-after-dismiss).
	func dismiss(reason: PlayerDismissReason, completion: (() -> Void)? = nil) {
		guard !closed else {
			completion?()
			return
		}
		closed = true
		viewModel.willTeardown()
		emit("onDismiss", markRemote([
			"positionSec": viewModel.position,
			"durationSec": viewModel.duration,
			"reason": reason.rawValue,
		]))

		// Full screen, they go down with it; over the panel, they would stay.
		if stand.place == .panel {
			viewModel.showEpisodeList = false
			viewModel.showSubtitleSearch = false
			screen.showsControls = false
		}
		stand.remove(viewController) { [weak self] in
			self?.detach()
			completion?()
		}
	}

	func teardownImmediately() {
		guard !closed else { return }
		closed = true
		viewModel.willTeardown()
		stand.removeImmediately(viewController)
		detach()
	}

	private func detach() {
		unfollowPlayback?()
		unfollowPlayback = nil
		unfollowVolume?()
		unfollowVolume = nil
		volumeWatch?.model.close()
		volumeWatch = nil
		screen.volumeIndicator = nil
		playback.detachScreen(viewModel)
		viewModel.engine = nil
		viewController = nil
		#if !targetEnvironment(macCatalyst)
		// A sheet the TV button opened goes down with the screen, which UIKit does not report.
		// From the panel it stands over the page, and stays up without this.
		if openedSheet {
			let sheet = OutputPickerPresenter.shared
			stand.place == .panel ? sheet.dismissForPlayer() : sheet.releaseRemoteScreenSheet()
		}
		#endif
		onTornDown()
	}
}

/// Hears the hub for the volume indicator; the hub holds its listeners weakly, the session holds this one.
private final class VolumeWatch: RemoteTargetListener {
	let model: VolumeIndicatorModel

	init(model: VolumeIndicatorModel) {
		self.model = model
	}

	func remoteTargetDidChange(_ snapshot: RemoteTargetSnapshot) {
		model.update(level: snapshot.volume, muted: snapshot.muted)
	}

	func remoteTargetDevicesDidChange(_ devices: [TargetDevice]) {}
}
#endif
