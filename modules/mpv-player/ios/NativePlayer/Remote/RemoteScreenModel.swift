import Foundation

/// What the TV button says: the TV's name, or that the session is coming back.
enum TargetLabel: Equatable {
	case name(String?)
	case reconnecting
}

/// Why the model closes the screen.
enum RemoteClose: Equatable {
	/// The film is over, or the list ended with nothing after it.
	case playbackEnded
	/// The connection to the TV is over.
	case remoteEnded
	/// The TV was stopped, from its remote or a sender.
	case remoteStopped

	/// The dismiss reason JS gets.
	var reason: String {
		switch self {
		case .playbackEnded: return "playbackEnded"
		case .remoteEnded: return "remoteEnded"
		case .remoteStopped: return "remoteStopped"
		}
	}
}

/// What the remote screen shows for the state of the TV, the design's table of states: a loading TV spins in
/// the play button, a reconnecting one dims the controls and cuts the transport, between two items the bar and
/// the track menus rest, a TV stopped on an error keeps the screen for its failure, and a stop from the TV's remote,
/// the end of the film or of the connection closes it. Pure. Twin: RemoteScreenModel.kt.
struct RemoteScreenModel: Equatable {
	var targetLabel: TargetLabel
	var controlsDimmed: Bool
	var transportEnabled: Bool
	var seekEnabled: Bool
	/// The bar and its times are drawn greyed: whenever they do not answer, but for an audio load too short to show.
	var barDimmed: Bool
	var trackMenusEnabled: Bool
	/// What the reduced player leaves out: it plays media our server does not know, so nothing comes from it.
	var showsEpisodes: Bool
	var showsTrackMenus: Bool
	var showsMoreMenu: Bool
	var showsPreviousNext: Bool
	var playShowsSpinner: Bool
	var nextUpVisible: Bool
	/// A failure, shown whatever the rest says.
	var failure: String?
	/// The failure offers to play on the phone instead.
	var canPlayHere: Bool
	/// The segment skip band may show: not over Play here, the one way out the failure offers.
	var showsSkip: Bool
	var closes: RemoteClose?
	/// The seek buttons of the transport.
	var showsSeek = true
	var showsAudio = true
	var showsSubtitles = true
	/// What the remote control panel holds; nothing for a Cast receiver.
	var controls = RemoteControls()

	/// Whether a failure shown while the TV was at `from` goes as it moves to `to`: the TV loads again or plays
	/// again. A TV already loading when the failure came (a timed out load) keeps it until it plays.
	static func failureClears(from: RemotePhase, to: RemotePhase) -> Bool {
		from != to && (to == .loading || to == .playing)
	}

	/// Whether the screen has seen the TV hold an item since it opened or took a new config, once the TV is at
	/// `phase`. Until then an end is the item before's (the SDK keeps a finished status), not this screen's.
	static func sawPlayback(before: Bool, phase: RemotePhase) -> Bool {
		before || phase == .playing || phase == .paused
	}

	/// The screen opens on the TV's state: its own item (`itemId`) playing or paused then counts as seen, so its end
	/// during the presentation closes the screen. A stale end, a load, or another item still playing (the screen
	/// opens before its item is sent) does not. A `reduced` config has no item id and shows what the TV plays now.
	static func sawPlaybackAtOpen(_ snapshot: RemotePlaybackSnapshot, itemId: String?, reduced: Bool = false) -> Bool {
		(reduced || (itemId != nil && itemId == snapshot.itemId)) && sawPlayback(before: false, phase: snapshot.phase)
	}

	/// `sawPlayback` for a new config of `itemId` while the TV is at `snapshot`: the item it holds already when JS
	/// followed it onto the next of its list, since no phase change comes before that item's end. That item loading
	/// counts too, so a stop while it loads closes as one during playback; another item waits for the TV to name it.
	/// A `reduced` config carries no item id and is built from what the TV holds now: its playback counts.
	static func sawPlaybackOnUpdate(itemId: String?, snapshot: RemotePlaybackSnapshot, reduced: Bool = false) -> Bool {
		if reduced { return sawPlayback(before: false, phase: snapshot.phase) }
		return itemId != nil && itemId == snapshot.itemId
			&& (snapshot.phase == .loading || sawPlayback(before: false, phase: snapshot.phase))
	}

	/// `sawPlayback` as the session follows the TV, for the screen of `itemId`: only that item loading or playing counts
	/// (`sawPlaybackOnUpdate`). The item the TV played before it, which its load replaces, neither ends nor stops it.
	static func sawPlayback(before: Bool, itemId: String?, snapshot: RemotePlaybackSnapshot, reduced: Bool = false) -> Bool {
		before || sawPlaybackOnUpdate(itemId: itemId, snapshot: snapshot, reduced: reduced)
	}

	/// `hasNext`: the phone knows an episode after this one. `reduced`: the TV plays media our server does not
	/// know, so there are no track menus. `canPlayHere` only counts with a `failure`. `sawPlayback`: see
	/// `sawPlayback(before:phase:)`; an end the screen never saw play neither closes it nor offers the next episode.
	static func of(
		_ snapshot: RemotePlaybackSnapshot, targetName: String?, hasNext: Bool, reduced: Bool, failure: String?,
		canPlayHere: Bool = false, sawPlayback: Bool = true
	) -> RemoteScreenModel {
		let reconnecting = snapshot.reconnecting
		// Something is loaded on the TV, so a seek or a track change has something to act on.
		let itemLoaded = [.loading, .playing, .paused].contains(snapshot.phase)
		// A Play On device says what it takes; a Cast receiver takes it all.
		let can = snapshot.capabilities
		let canSeek = can?.seek != false
		let seekEnabled = !reconnecting && itemLoaded && canSeek
		// What a load of ours that failed left on the TV ends or stops nothing of it: the failure JS says stays.
		let ended = snapshot.phase == .ended && sawPlayback && !snapshot.afterFailedLoad
		// The reduced player knows nothing after what plays, nor how to play it on the phone.
		let next = hasNext && !reduced
		let playHere = failure != nil && canPlayHere && !reduced
		let closes: RemoteClose?
		if !snapshot.connected {
			closes = .remoteEnded
		} else if ended, !next {
			closes = .playbackEnded
		} else if snapshot.stopRequested, !snapshot.afterFailedLoad, !reconnecting, sawPlayback, failure == nil {
			// A Stop, not an error: an error waits for its failure from JS, and a failure shown stays.
			closes = .remoteStopped
		} else {
			closes = nil
		}
		return RemoteScreenModel(
			targetLabel: reconnecting ? .reconnecting : .name(targetName),
			controlsDimmed: reconnecting,
			transportEnabled: !reconnecting,
			seekEnabled: seekEnabled,
			// A device that takes no seek still shows where it is.
			barDimmed: reconnecting || !itemLoaded,
			trackMenusEnabled: !reconnecting && itemLoaded && !reduced,
			showsEpisodes: !reduced,
			showsTrackMenus: !reduced,
			// Its chapters seek, and a Play On device has no quality of ours.
			showsMoreMenu: !reduced && canSeek,
			showsPreviousNext: !reduced && can?.skip != false,
			playShowsSpinner: !reconnecting && (snapshot.phase == .loading || snapshot.phase == .between),
			nextUpVisible: snapshot.connected && ended && next,
			failure: failure,
			canPlayHere: playHere,
			showsSkip: !playHere && canSeek,
			closes: closes,
			showsSeek: canSeek,
			showsAudio: can?.audioTracks != false,
			showsSubtitles: can?.subtitleTracks != false,
			controls: RemoteControls(can)
		)
	}
}

/// What a device can be told beside what it plays: the navigation pad, a text typed on it, a message shown on it.
struct RemoteControls: Equatable {
	var navigate = false
	var text = false
	var message = false

	var any: Bool { navigate || text || message }
}

extension RemoteControls {
	/// What a Play On device takes; a Cast receiver, without capabilities, takes none of them.
	init(_ capabilities: PlayOnCapabilities?) {
		self.init(
			navigate: capabilities?.navigate == true, text: capabilities?.text == true,
			message: capabilities?.message == true
		)
	}
}

/// Counts the failures the screen took away. An engine error goes to JS with the count of its moment, and JS's failure
/// for it comes back with it: once the TV loaded or played again since, that failure is late and stays away. A failure
/// with no mark is a send's own, always shown. Main thread only. Twin: RemoteFailureMarks in RemoteScreenModel.kt.
struct RemoteFailureMarks {
	private(set) var current = 0

	mutating func cleared() {
		current += 1
	}

	func accepts(_ mark: Int?) -> Bool {
		mark == nil || mark == current
	}
}
