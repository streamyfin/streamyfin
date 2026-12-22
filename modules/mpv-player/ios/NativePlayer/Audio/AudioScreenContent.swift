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

/// The button a menu line is under. The raw values are JS's (AudioPlayerMenuGroup).
enum AudioMenuGroup: String {
	case more, sleepTimer, speed
}

/// A line of one of the screen's menus, as JS wrote it (AudioPlayerMenuLine).
struct AudioMenuLine: Equatable, Identifiable {
	let id: String
	let group: AudioMenuGroup
	let label: String
	/// The menu's heading, not a choice.
	let isTitle: Bool
	/// JS's name for it; one the menus do not know draws nothing.
	let icon: String?
	let checked: Bool
	let enabled: Bool
	let destructive: Bool
	let separatorBefore: Bool
}

/// One button's menu: its heading and its choices, in JS's order.
struct AudioButtonMenu: Equatable {
	let title: String?
	let lines: [AudioMenuLine]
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
	/// The TV's session is coming back.
	var reconnecting = false
	/// Every button's lines, mixed.
	var menu: [AudioMenuLine] = []
}

/// What each place of the remote screen holds when it shows the audio session instead of a video on the TV. A button
/// the output lacks is left out; one that cannot answer now stays, disabled. Pure. Twin: AudioScreenContent.kt.
struct AudioScreenContent: Equatable {
	let transport: [AudioTransportSlot]
	let trailing: AudioTrailing?
	let bottom: [AudioBottomItem]
	let outputName: String?
	let barNote: String?
	let more: AudioButtonMenu
	let sleepTimer: AudioButtonMenu
	let speed: AudioButtonMenu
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
			more: menu(.more, in: input.menu),
			sleepTimer: menu(.sleepTimer, in: input.menu),
			speed: menu(.speed, in: input.menu),
			// Nothing of the TV to follow but its reconnection, which JS says: what a video has and the audio session does
			// not is off, and nothing closes the screen but JS and the user.
			screenModel: RemoteScreenModel(
				targetLabel: input.reconnecting ? .reconnecting : .name(input.outputName),
				controlsDimmed: input.reconnecting,
				transportEnabled: !input.reconnecting,
				seekEnabled: !input.reconnecting && input.durationSec > 0,
				trackMenusEnabled: false,
				showsEpisodes: false,
				showsTrackMenus: false,
				showsMoreMenu: true,
				showsPreviousNext: offers.showsPreviousNext,
				playShowsSpinner: !input.reconnecting && input.loading,
				nextUpVisible: false,
				failure: nil,
				canPlayHere: false,
				showsSkip: false,
				closes: nil
			)
		)
	}

	private static func menu(_ group: AudioMenuGroup, in lines: [AudioMenuLine]) -> AudioButtonMenu {
		let own = lines.filter { $0.group == group }
		return AudioButtonMenu(title: own.first(where: \.isTitle)?.label, lines: own.filter { !$0.isTitle })
	}
}
