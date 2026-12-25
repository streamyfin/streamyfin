#if os(iOS)
import ExpoModulesCore
import UIKit

/// The remote's screen over the app's audio session, music or a book, on this device or on a TV. It plays nothing and
/// follows nothing: JS publishes what the session does (present, update, updatePosition), each press goes back to JS as
/// one `onAudioPlayerAction`, and it closes when JS or the user says so, which stops nothing. Every event it emits is
/// marked audio. Twin: AudioPlayerSession.kt.
final class AudioPlayerSession: PresentedPlayer {
	let viewModel: PlayerViewModel
	let screen: RemoteScreenState
	let acceptsJsTransport = false

	private let emit: (String, [String: Any]) -> Void
	private let onTornDown: () -> Void
	private let presenterProvider: () -> UIViewController?
	/// Held here: the view model holds its engine weakly.
	private let engine: RelayEngine
	private var viewController: RemotePlayerViewController?
	private let stand = PlayerScreenStand()
	private var closed = false
	private var openedSheet = false
	/// What the view model and the colors were last given: a config goes out each second while the timer runs, and only
	/// what changed is published again.
	private var chrome: AudioChrome?
	private var colors: AudioTint?
	private var input: AudioScreenInput?
	private lazy var loading = LoadingDelay(schedule: mainQueueSchedule) { [weak self] in self?.showContent() }
	/// The track this device plays now, as the output sheet's row for it says; nil when it plays nothing here.
	private var playingHere: String?

	init(
		emit: @escaping (String, [String: Any]) -> Void,
		onTornDown: @escaping () -> Void,
		presenterProvider: @escaping () -> UIViewController? = { nil }
	) {
		let viewModel = PlayerViewModel()
		self.viewModel = viewModel
		screen = RemoteScreenState(viewModel: viewModel)
		self.emit = emit
		self.onTornDown = onTornDown
		self.presenterProvider = presenterProvider
		let send: ([String: Any]) -> Void = { emit("onAudioPlayerAction", markAudio($0)) }
		engine = RelayEngine(now: { CACurrentMediaTime() * 1000 }, send: { send($0.body) })

		viewModel.emit = { name, body in emit(name, markAudio(body)) }
		viewModel.onDismissRequested = { [weak self] reason in
			// A drag can end while the screen slides away.
			guard let self, !self.closed else { return }
			if let place = PlayerPanelFrame.closeAsks(reason: reason.rawValue, closesToPanel: self.screen.closesToPanel) {
				emit("onPlaceRequested", markAudio(["place": place.rawValue]))
			} else {
				self.dismiss(reason: reason)
			}
		}
		screen.askFullScreen = { [weak self, weak viewModel] in
			guard let self, !self.closed else { return }
			viewModel?.haptic()
			emit("onPlaceRequested", markAudio(["place": PlayerScreenPlace.fullScreen.rawValue]))
		}
		screen.sendAudio = { [weak self, weak viewModel] body in
			guard let self, let viewModel, !self.closed else { return }
			// Rows asked for by a scroll, and a panel swiped away, are no press.
			if body["around"] == nil, body["type"] as? String != "listClose" { viewModel.haptic() }
			// What the bar shows, which moves on by itself: a bookmark goes where it was read.
			send(body.merging(["barSec": viewModel.displayPosition]) { own, _ in own })
		}
	}

	/// `onPresented` runs once the screen is up.
	func present(config: AudioPlayerConfigRecord, onPresented: @escaping () -> Void) throws {
		#if !targetEnvironment(macCatalyst)
		// Opened from the app's output sheet: the sheet goes first, as for the other players.
		OutputPickerPresenter.shared.dismissForPlayer()
		#endif
		viewModel.engine = engine
		// Before the first publish, which says the state it starts from.
		engine.delegate = viewModel
		viewModel.followCast()
		#if !targetEnvironment(macCatalyst)
		// The sheet of the app's own output button: a receiver chosen there takes the queue, which JS moves. It offers no
		// Continue here, the session goes on by itself. Its Remote is JS's to open: the TV may play a film meanwhile.
		viewModel.onOutputSheetRequested = { [weak self, weak viewModel] anchor in
			guard let self, let viewModel else { return }
			self.openedSheet = true
			let sheet = OutputPickerPresenter.shared
			sheet.strings = OutputPickerStrings(viewModel.outputPickerStrings)
			sheet.present(anchor: anchor, playingHere: self.playingHere, onRemote: sheet.openRemote)
		}
		#endif
		apply(config)

		let vc = RemotePlayerViewController(viewModel: viewModel, screen: screen)
		viewController = vc
		let place = PlayerScreenPlace(rawValue: config.place) ?? .fullScreen
		screen.place = place
		screen.closesToPanel = config.closesToPanel
		try stand.present(vc, place: place, from: presenterProvider(), onPresented: onPresented)
	}

	/// What the session became, in place; false when no screen is open.
	func update(config: AudioPlayerConfigRecord) -> Bool {
		guard viewController != nil, !closed else { return false }
		apply(config)
		updatePlace(config.place, closesToPanel: config.closesToPanel)
		return true
	}

	/// The screen goes where the config wants it, still open.
	private func updatePlace(_ place: String, closesToPanel: Bool) {
		guard let viewController, !closed else { return }
		let place = PlayerScreenPlace(rawValue: place) ?? .fullScreen
		screen.closesToPanel = closesToPanel
		if screen.place != place { screen.place = place }
		stand.move(viewController, to: place)
	}

	func updatePosition(positionSec: Double, durationSec: Double) {
		engine.publishPosition(positionSec: positionSec, durationSec: durationSec)
	}

	private func apply(_ config: AudioPlayerConfigRecord) {
		let itemId = config.metadata?.itemId
		let next = AudioChrome(config)
		if next != chrome {
			chrome = next
			var present = config.toPresentConfig()
			// apply() starts the view model at the config's position. The same track keeps its own, so that a bar just
			// dragged stays where it was let go.
			present.stream.startPositionSec = itemId == engine.currentItemId ? engine.getCurrentPosition() : config.positionSec
			viewModel.apply(config: present)
		}
		// The bar moves on by itself between two positions, at this speed.
		if viewModel.speed != config.rate { viewModel.speed = config.rate }
		input = config.toScreenInput()
		loading.update(loading: config.loading)
		showContent()
		if screen.audioTimerLabel.text != config.sleepTimerLabel { screen.audioTimerLabel.text = config.sleepTimerLabel }
		if screen.audioTimerLabel.spoken != config.sleepTimerSpoken { screen.audioTimerLabel.spoken = config.sleepTimerSpoken }
		screen.publishList(config.list?.toList())
		// Against what the view model holds: it empties them itself as the panel opens and closes.
		let technical = (config.technicalLines ?? []).map { (label: $0.label, value: $0.value) }
		if !technical.elementsEqual(viewModel.technicalLines, by: ==) { viewModel.technicalLines = technical }
		let tint = AudioTint(top: config.tint?.top, bottom: config.tint?.bottom, accent: config.tint?.accent)
		if tint != colors {
			colors = tint
			screen.colors = RemoteColors.of(top: tint.top, bottom: tint.bottom, accent: tint.accent)
		}
		playingHere = config.playing && config.outputName == nil ? config.metadata?.title : nil
		engine.publish(
			playing: config.playing, loading: config.loading, positionSec: config.positionSec,
			durationSec: config.durationSec, rate: config.rate, itemId: itemId
		)
	}

	/// Again when a load has lasted, with nothing new from JS.
	private func showContent() {
		guard let input else { return }
		let content = AudioScreenContent.of(input, showsLoading: loading.shows)
		if screen.audio != content { screen.audio = content }
	}

	/// Emits onDismiss and slides the screen away; the audio plays on. The module forgets the session only once the
	/// screen is gone, as it does the other players' (learned fact native-player-presented-after-dismiss).
	func dismiss(reason: PlayerDismissReason, completion: (() -> Void)? = nil) {
		guard !closed else {
			completion?()
			return
		}
		closed = true
		viewModel.willTeardown()
		emit("onDismiss", markAudio([
			"positionSec": viewModel.position,
			"durationSec": viewModel.duration,
			"reason": reason.rawValue,
		]))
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
		loading.close()
		engine.shutdown()
		viewModel.engine = nil
		viewController = nil
		#if !targetEnvironment(macCatalyst)
		// A sheet the output button opened goes down with the screen, which UIKit does not report.
		// From the panel it stands over the page, and stays up without this.
		if openedSheet {
			let sheet = OutputPickerPresenter.shared
			stand.place == .panel ? sheet.dismissForPlayer() : sheet.releaseRemoteScreenSheet()
		}
		#endif
		onTornDown()
	}
}

/// The part of a config the shared view model takes. Records do not compare.
private struct AudioChrome: Equatable {
	let itemId: String?
	let title: String?
	let subtitle: String?
	let artworkUri: String?
	let artworkAspectRatio: Double?
	let artworkHeaders: [String: String]?
	let imageHeaders: [String: String]?
	let seekForwardSec: Double
	let seekBackwardSec: Double
	let hapticsEnabled: Bool
	let strings: [String: String]
	let outputPickerStrings: [String: String]

	init(_ config: AudioPlayerConfigRecord) {
		itemId = config.metadata?.itemId
		title = config.metadata?.title
		subtitle = config.metadata?.subtitle
		artworkUri = config.metadata?.artworkUri
		artworkAspectRatio = config.metadata?.artworkAspectRatio
		artworkHeaders = config.metadata?.artworkHeaders
		imageHeaders = config.imageHeaders
		seekForwardSec = config.ui.seekForwardSec
		seekBackwardSec = config.ui.seekBackwardSec
		hapticsEnabled = config.ui.hapticsEnabled
		strings = config.ui.strings
		outputPickerStrings = config.ui.outputPickerStrings
	}
}

private struct AudioTint: Equatable {
	let top: String?
	let bottom: String?
	let accent: String?
}
#endif
