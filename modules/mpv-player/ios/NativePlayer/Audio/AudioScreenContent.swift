import Foundation

/// How the queue repeats. The raw values are JS's (RepeatMode).
enum AudioRepeat: String {
	case off, all, one
}

/// One button of the audio screen's transport, left to right.
enum AudioTransportSlot: Equatable {
	case shuffle(on: Bool, enabled: Bool)
	case previous(enabled: Bool)
	case play
	case next(enabled: Bool)
	case repeatMode(AudioRepeat)
}

/// What stands on the right of the titles.
enum AudioTrailing: Equatable {
	case favorite(on: Bool)
}

/// One button on the right of the bottom row, or of the top bar where that row goes there.
enum AudioBottomItem: Equatable {
	/// Lit while a timer runs. Its time left is apart, in RemoteScreenState.audioTimerLabel: it changes each second.
	case sleepTimer(on: Bool)
	case queue
}

/// The bar's right side on the audio screen: the time left, and `note` before it.
struct AudioBarTimes: Equatable {
	let note: String?
}

/// The speeds an output plays at.
struct AudioRateRange: Equatable {
	var min: Double
	var max: Double
}

/// Which buttons the screen draws, and which answer: JS's AudioPlayerCapabilities.
struct AudioCapabilities: Equatable {
	var shuffle: Bool
	var shuffleEnabled: Bool
	var repeatMode: Bool
	var favorite: Bool
	var queue: Bool
	var queueEdit: Bool
	var sleepTimer: Bool
	var speed: AudioRateRange?
	var bookmark: Bool
	var bookPanel: Bool
	var showsPreviousNext: Bool
	var canGoNext: Bool
}

/// What JS sent of the audio session, in plain values (AudioPlayerConfigRecord.toScreenInput).
struct AudioScreenInput: Equatable {
	/// "music" | "book".
	var kind: String
	var loading: Bool
	var durationSec: Double
	var capabilities: AudioCapabilities
	var shuffled: Bool
	var repeatMode: AudioRepeat
	var favorite: Bool
	var sleepTimerLabel: String?
	/// The TV's name; nil on this device.
	var outputName: String?
}

/// What each place of the remote screen holds when it shows the audio session instead of a video on the TV. A button
/// the output lacks is left out; one that cannot answer now stays, disabled. Pure. Twin: AudioScreenContent.kt.
struct AudioScreenContent: Equatable {
	let transport: [AudioTransportSlot]
	let trailing: AudioTrailing?
	let bottom: [AudioBottomItem]
	let outputName: String?
	let barNote: String?
	let screenModel: RemoteScreenModel

	static func of(_ input: AudioScreenInput) -> AudioScreenContent {
		let offers = input.capabilities
		var transport: [AudioTransportSlot] = []
		if offers.shuffle { transport.append(.shuffle(on: input.shuffled, enabled: offers.shuffleEnabled)) }
		// Previous always answers: on the first track the session starts it again.
		if offers.showsPreviousNext { transport.append(.previous(enabled: true)) }
		transport.append(.play)
		if offers.showsPreviousNext { transport.append(.next(enabled: offers.canGoNext)) }
		if offers.repeatMode { transport.append(.repeatMode(input.repeatMode)) }
		var bottom: [AudioBottomItem] = []
		if offers.sleepTimer { bottom.append(.sleepTimer(on: input.sleepTimerLabel != nil)) }
		if offers.queue { bottom.append(.queue) }
		return AudioScreenContent(
			transport: transport,
			trailing: offers.favorite ? .favorite(on: input.favorite) : nil,
			bottom: bottom,
			outputName: input.outputName,
			barNote: nil,
			// No TV to follow: what a video has and the audio session does not is off, and nothing closes the screen but
			// JS and the user.
			screenModel: RemoteScreenModel(
				targetLabel: .name(input.outputName),
				controlsDimmed: false,
				transportEnabled: true,
				seekEnabled: input.durationSec > 0,
				trackMenusEnabled: false,
				showsEpisodes: false,
				showsTrackMenus: false,
				showsMoreMenu: true,
				showsPreviousNext: offers.showsPreviousNext,
				playShowsSpinner: input.loading,
				nextUpVisible: false,
				failure: nil,
				canPlayHere: false,
				showsSkip: false,
				closes: nil
			)
		)
	}
}
