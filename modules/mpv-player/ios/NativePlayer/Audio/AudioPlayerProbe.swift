#if DEBUG && os(iOS) && !targetEnvironment(macCatalyst)
import Foundation

/// The device proof of the audio screen, in debug builds only: `-AudioPlayerProbe YES` at launch arms it, and each
/// `expo.modules.mpvplayer.AUDIO_PLAYER_PROBE` Darwin notification then opens the screen on a made up queue, with no
/// audio session and no TV. On a simulator:
/// `xcrun simctl spawn <udid> notifyutil -p expo.modules.mpvplayer.AUDIO_PLAYER_PROBE`. The probe stands for the
/// session: it logs each action, then answers it. Not presented at launch, for RemotePlayerProbe's reason, and around
/// the module as it is. Its lines go through Logger under [AudioPlayerProbe], in `tmp/logs.txt` of the app's container.
/// At launch too, as Android's extras: `-AudioPlayerProbeArtwork <url>` (a `file://` one too),
/// `-AudioPlayerProbeTint '#top,#bottom,#accent'`, `-AudioPlayerProbeOutput <TV name>`, which plays the queue and can
/// neither shuffle nor sleep, `-AudioPlayerProbeReconnecting YES`, that TV's session coming back,
/// `-AudioPlayerProbeTitle <title>`, `-AudioPlayerProbeDelay <ms>`, how late the answers come,
/// `-AudioPlayerProbeQueue <tracks>`, `-AudioPlayerProbeTrack <index>`, the one it starts on,
/// `-AudioPlayerProbeReadOnly YES`, `-AudioPlayerProbeRefuseMoves YES`, no answer to a move,
/// `-AudioPlayerProbeList playlists`, what the queue button opens, `-AudioPlayerProbeRefuseCreate YES` and
/// `-AudioPlayerProbeRefuseAdd YES`, what that list fails at. `-AudioPlayerProbeBook YES` plays a book instead, which a
/// TV plays with its speed and its timer: `-AudioPlayerProbeChapters <n>`, 12 by default,
/// `-AudioPlayerProbeFinished YES`, at its end, `-AudioPlayerProbeBookmarks <n>`, 3 by default and at most, and
/// `-AudioPlayerProbeTabs <chapters>,<bookmarks>,<up next>`, its panes' titles. Android: AudioPlayerProbe.kt.
enum AudioPlayerProbe {
	static let launchArgument = "AudioPlayerProbe"
	static let notification = "expo.modules.mpvplayer.AUDIO_PLAYER_PROBE"
	private static let clockMs: Double = 1_000
	/// What the log says of an action, in this order.
	private static let logged = ["type", "positionSec", "direction", "rate", "list", "id", "from", "to", "around", "text"]
	private static var current: AudioPlayerSession?
	private static var cancelClock: (() -> Void)?
	private static let log: (String) -> Void = { Logger.shared.log($0, type: "AudioPlayerProbe") }

	static func arm() {
		CFNotificationCenterAddObserver(
			CFNotificationCenterGetDarwinNotifyCenter(), nil,
			{ _, _, _, _, _ in DispatchQueue.main.async { AudioPlayerProbe.run() } },
			notification as CFString, nil, .deliverImmediately
		)
		log("armed")
	}

	/// One screen at a time: a notification while one is up does nothing.
	static func run() {
		if current != nil { return log("already presented") }
		let look = ProbeLook(UserDefaults.standard)
		let music = ProbeMusic(look)
		let session = AudioPlayerSession(
			emit: { name, body in
				if name == "onDismiss" { log("dismissed: \(body["reason"] ?? "-")") }
				if name == "onTechnicalInfoRequested" || name == "onTechnicalInfoClosed" {
					log(name)
					answer(music, look.delayMs) {
						music.technicalInfo = name == "onTechnicalInfoRequested"
						return nil
					}
				}
				guard name == "onAudioPlayerAction" else { return }
				log("action \(logged.compactMap { body[$0].map { "\($0)" } }.joined(separator: " "))")
				let type = body["type"] as? String
				if type == "listMove", look.refuseMoves { return }
				// The wait shows at once: it is what comes after it that is late.
				answer(music, type == "listSubmit" ? 0 : look.delayMs) { music.apply(body) }
			},
			onTornDown: {
				cancelClock?()
				cancelClock = nil
				current = nil
			}
		)
		current = session
		do {
			try session.present(config: music.config()) {
				log("presented on \(look.output ?? "this device")")
			}
		} catch {
			session.teardownImmediately()
			return log("failed: \(error.localizedDescription)")
		}
		tick(session, music)
	}

	/// Later, even with no delay, as JS answers; some answers come in two times.
	private static func answer(_ music: ProbeMusic, _ delayMs: Double, _ change: @escaping () -> ProbeSequel?) {
		let asked = current
		_ = mainQueueSchedule(delayMs) {
			guard let asked, asked === current else { return }
			let sequel = change()
			_ = asked.update(config: music.config())
			log("published \(music.position), \(music.playing ? "playing" : "paused")")
			guard let sequel else { return }
			answer(music, sequel.delayMs) {
				sequel.change()
				return nil
			}
		}
	}

	private static func tick(_ session: AudioPlayerSession, _ music: ProbeMusic) {
		cancelClock = mainQueueSchedule(clockMs) {
			let place = music.place
			let timed = music.tickTimer()
			let moved = music.tick()
			if timed || music.place != place {
				_ = session.update(config: music.config())
			} else if moved {
				session.updatePosition(positionSec: music.position, durationSec: music.durationSec)
			}
			tick(session, music)
		}
	}
}

/// The probe's launch arguments.
private struct ProbeLook {
	let artwork: String?
	let tint: String?
	let output: String?
	let reconnecting: Bool
	let title: String?
	let delayMs: Double
	let queue: Int
	let track: Int
	let readOnly: Bool
	let refuseMoves: Bool
	let list: String?
	let refuseCreate: Bool
	let refuseAdd: Bool
	let book: Bool
	let chapters: Int
	let finished: Bool
	let bookmarks: Int
	let tabs: String?

	init(_ defaults: UserDefaults) {
		func key(_ name: String) -> String { "\(AudioPlayerProbe.launchArgument)\(name)" }
		artwork = defaults.string(forKey: key("Artwork"))
		tint = defaults.string(forKey: key("Tint"))
		output = defaults.string(forKey: key("Output"))
		reconnecting = defaults.bool(forKey: key("Reconnecting"))
		title = defaults.string(forKey: key("Title"))
		delayMs = defaults.double(forKey: key("Delay"))
		queue = defaults.object(forKey: key("Queue")) == nil ? 11 : max(defaults.integer(forKey: key("Queue")), 0)
		track = defaults.integer(forKey: key("Track"))
		readOnly = defaults.bool(forKey: key("ReadOnly"))
		refuseMoves = defaults.bool(forKey: key("RefuseMoves"))
		list = defaults.string(forKey: key("List"))
		refuseCreate = defaults.bool(forKey: key("RefuseCreate"))
		refuseAdd = defaults.bool(forKey: key("RefuseAdd"))
		book = defaults.bool(forKey: key("Book"))
		chapters = defaults.object(forKey: key("Chapters")) == nil ? 12 : defaults.integer(forKey: key("Chapters"))
		finished = defaults.bool(forKey: key("Finished"))
		bookmarks = defaults.object(forKey: key("Bookmarks")) == nil ? 3 : defaults.integer(forKey: key("Bookmarks"))
		tabs = defaults.string(forKey: key("Tabs"))
	}
}

/// What an answer becomes `delayMs` after it.
private struct ProbeSequel {
	let delayMs: Double
	let change: () -> Void
}

/// The app's audio session, made up: a queue on a clock of one second, or a book.
private final class ProbeMusic {
	private static let trackSec: Double = 240
	private static let artist = "Bench artist"
	private static let queueList = "queue"
	private static let playlists = "playlists"
	private static let newPlaylist = "playlist.new"
	private static let playlistNames = ["Road songs", "Quiet evenings", "Sunday morning"]
	/// AUDIO_PLAYER_LIST_WINDOW (constants/AudioPlayer.ts).
	private static let listWindow = 400
	/// How long the check of an add stays before the list closes.
	private static let checkMs: Double = 1_000
	private static let sleepMinutes = [5, 10, 15, 30, 45, 60, 90]
	/// The one length it runs; the others only write their line in the log.
	private static let runningMinutes = 30

	private let look: ProbeLook
	/// The tracks by their number, in the order they play.
	private var queue: [Int]
	/// The place in `queue` of the track playing.
	private var track: Int
	private var inTrack: Double = 0
	/// What plays instead of the queue; nil for music.
	private let book: ProbeBook?
	private(set) var playing = false
	private var shuffled = false
	private var repeatMode = AudioRepeat.off
	private var favorite = false
	/// What is left of the sleep timer, in seconds; nil when it is off.
	private var timer: Int?
	/// The panel is open: its lines go out with the config.
	var technicalInfo = false
	/// The list the panel shows, nil while it is closed, with what is only its own.
	private var openList: String?
	private var around: Int?
	private var prompt: AudioPlayerListPromptRecord?
	private var checkedRow: String?
	private var listError: String?

	init(_ look: ProbeLook) {
		self.look = look
		queue = Array(1..<look.queue + 1)
		track = min(max(look.track, 0), max(look.queue - 1, 0))
		book = look.book ? ProbeBook(
			chapters: look.chapters, finished: look.finished, bookmarks: look.bookmarks,
			tabs: look.tabs?.components(separatedBy: ",")
		) : nil
	}

	/// What the bar is of: the track's place in the queue, or the chapter's in the book.
	var place: Int { book?.chapter ?? track }
	/// In the bar.
	var position: Double { book?.inChapter ?? inTrack }
	var durationSec: Double { book == nil ? Self.trackSec : ProbeBook.chapterSec }

	/// One second later; false when nothing moved.
	func tick() -> Bool {
		guard playing else { return false }
		if let book {
			playing = book.tick()
			return true
		}
		inTrack += 1
		if inTrack >= Self.trackSec { go(to: track + 1) }
		return true
	}

	/// One second less of the sleep timer, paused or not: the bench reads it without starting a track. False when off.
	func tickTimer() -> Bool {
		guard let left = timer else { return false }
		timer = left > 1 ? left - 1 : nil
		return true
	}

	func apply(_ action: [String: Any]) -> ProbeSequel? {
		if book?.apply(action) == true { return nil }
		switch action["type"] as? String {
		case "play": playing = true
		case "pause": playing = false
		case "seek": inTrack = action["positionSec"] as? Double ?? inTrack
		case "next": go(to: track + 1)
		case "previous": go(to: track - 1)
		case "shuffle": shuffled.toggle()
		case "repeat":
			switch repeatMode {
			case .off: repeatMode = .all
			case .all: repeatMode = .one
			case .one: repeatMode = .off
			}
		case "favorite": favorite.toggle()
		case "bookmark":
			book?.bookmarked = true
			return ProbeSequel(delayMs: ProbeBook.bookmarkMs) { self.book?.bookmarked = false }
		case "menu":
			switch action["id"] as? String {
			case "sleep.\(Self.runningMinutes)": timer = Self.runningMinutes * 60
			case "sleep.off": timer = nil
			default: break
			}
		case "listOpen":
			let asked = action["list"] as? String
			show(book != nil || asked == Self.playlists ? asked : look.list ?? Self.queueList)
			around = action["around"] as? Int
		case "listClose": show(nil)
		case "listPlay":
			guard let id = action["id"] as? String else { break }
			if openList == Self.playlists { return choosePlaylist(id) }
			go(to: queue.firstIndex { rowId($0) == id } ?? track)
		case "listMove":
			guard let from = action["from"] as? Int, let to = action["to"] as? Int else { break }
			reorder { $0.insert($0.remove(at: from), at: to) }
		case "listRemove": reorder { queue in queue.removeAll { rowId($0) == action["id"] as? String } }
		case "listSubmit": return createPlaylist()
		default: break
		}
		return nil
	}

	private func go(to index: Int) {
		track = min(max(index, 0), max(queue.count - 1, 0))
		inTrack = 0
	}

	private func show(_ list: String?) {
		openList = list
		around = nil
		prompt = nil
		checkedRow = nil
		listError = nil
	}

	/// The queue changes around the track playing, which plays on.
	private func reorder(_ change: (inout [Int]) -> Void) {
		let playing = queue[track]
		change(&queue)
		track = queue.firstIndex(of: playing) ?? 0
	}

	private func choosePlaylist(_ id: String) -> ProbeSequel? {
		if id == Self.newPlaylist {
			let field = AudioPlayerListPromptRecord()
			field.title = "Create playlist"
			field.value = title(number)
			field.placeholder = "Playlist name"
			field.confirm = "Create"
			field.cancel = "Back"
			prompt = field
			return nil
		}
		if look.refuseAdd {
			listError = "Failed to add to playlist"
			return nil
		}
		checkedRow = id
		return ProbeSequel(delayMs: Self.checkMs) { self.show(nil) }
	}

	private func createPlaylist() -> ProbeSequel {
		prompt?.busy = "Loading..."
		prompt?.error = nil
		return ProbeSequel(delayMs: look.delayMs) {
			guard self.look.refuseCreate else { return self.show(nil) }
			self.prompt?.busy = nil
			self.prompt?.error = "Failed to create playlist"
		}
	}

	/// The number of the track playing.
	private var number: Int { queue.indices.contains(track) ? queue[track] : 1 }

	private func title(_ number: Int) -> String { look.title ?? "Bench track \(number)" }

	private func rowId(_ number: Int) -> String { "probe-\(number)" }

	private func row(_ id: String, _ title: String, _ subtitle: String) -> AudioPlayerListRowRecord {
		let row = AudioPlayerListRowRecord()
		row.id = id
		row.title = title
		row.subtitle = subtitle
		row.imageUri = look.artwork
		row.check = id == checkedRow ? "Added to \(title)" : nil
		return row
	}

	/// The queue from the track playing on, a window of it: the app's own is queueList (utils/audioPlayer).
	private func queueRows() -> AudioPlayerListRecord {
		let listed = queue.count - track
		let list = AudioPlayerListRecord()
		list.id = Self.queueList
		list.title = "Queue"
		list.caption = listed > 0 ? "\(listed) tracks" : nil
		list.note = look.readOnly ? "The order can't be changed while this TV is playing." : nil
		list.emptyText = "The queue is empty"
		list.editable = !look.readOnly
		list.currentId = queue.isEmpty ? nil : rowId(number)
		list.currentLabel = "Now playing"
		list.nextLabel = "Up next"
		list.first = track
		list.total = queue.count
		list.offset = max(min((around ?? track) - Self.listWindow / 2, queue.count - Self.listWindow), track)
		list.rows = queue.dropFirst(list.offset).prefix(Self.listWindow).map { row(rowId($0), title($0), Self.artist) }
		return list
	}

	private func playlistRows() -> AudioPlayerListRecord {
		let list = AudioPlayerListRecord()
		list.id = Self.playlists
		list.title = "Add to playlist"
		list.emptyText = "No playlists"
		list.rows = Self.playlistNames.enumerated().map { row("playlist-\($0.offset + 1)", $0.element, "12 tracks") }
		list.total = list.rows.count
		let action = AudioPlayerListActionRecord()
		action.id = Self.newPlaylist
		action.title = "Create new playlist"
		list.action = action
		list.prompt = prompt
		list.error = listError
		return list
	}

	private func line(
		_ group: AudioMenuGroup, _ id: String, _ label: String, icon: String? = nil, checked: Bool = false
	) -> AudioPlayerMenuLineRecord {
		let line = AudioPlayerMenuLineRecord()
		line.id = id
		line.group = group.rawValue
		line.label = label
		line.icon = icon
		line.checked = checked
		return line
	}

	/// The sleep timer's lines, and four of More: one with an icon, one checked, one greyed, one red under a separator.
	private func menu() -> [AudioPlayerMenuLineRecord] {
		let title = line(.sleepTimer, "sleep.title", "Sleep")
		title.role = "title"
		let greyed = line(.more, "addToPlaylist", "Add to playlist", icon: "addToPlaylist")
		greyed.enabled = false
		let red = line(.more, "delete", "Delete download", icon: "delete")
		red.destructive = true
		red.separatorBefore = true
		return [title, line(.sleepTimer, "sleep.off", "Off", checked: timer == nil)]
			+ Self.sleepMinutes.map {
				line(.sleepTimer, "sleep.\($0)", "\($0) minutes", checked: timer != nil && $0 == Self.runningMinutes)
			}
			+ [
				line(.sleepTimer, "sleep.end", "End of track"),
				line(.more, "playNext", "Play next", icon: "playNext"),
				line(.more, "downloaded", "Downloaded", icon: "downloaded", checked: true), greyed, red,
			]
	}

	private func technicalLines() -> [RemoteTechnicalLineRecord] {
		[("Audio codec", "AAC"), ("Bitrate", "62.81 Kbps"), ("Play method", "Direct Play")].map {
			let line = RemoteTechnicalLineRecord()
			line.label = $0.0
			line.value = $0.1
			return line
		}
	}

	func config() -> AudioPlayerConfigRecord {
		let metadata = MetadataRecord()
		metadata.itemId = rowId(number)
		metadata.title = title(number)
		metadata.subtitle = Self.artist
		metadata.artworkUri = look.artwork
		metadata.artworkAspectRatio = 1
		let offers = AudioPlayerCapabilitiesRecord()
		offers.shuffle = true
		offers.shuffleEnabled = look.output == nil
		offers.repeatMode = true
		offers.favorite = true
		offers.queue = true
		offers.queueEdit = look.output == nil
		offers.sleepTimer = look.output == nil
		offers.showsPreviousNext = true
		offers.canGoNext = track < queue.count - 1
		let config = AudioPlayerConfigRecord()
		config.metadata = metadata
		config.playing = playing
		config.positionSec = inTrack
		config.durationSec = Self.trackSec
		config.capabilities = offers
		config.shuffled = shuffled
		config.repeatMode = repeatMode.rawValue
		config.favorite = favorite
		config.sleepTimerLabel = timer.map { String(format: "%d:%02d", $0 / 60, $0 % 60) }
		config.sleepTimerSpoken = timer.map { "\(($0 + 59) / 60) minutes" }
		config.outputName = look.output
		config.reconnecting = look.reconnecting
		config.menu = menu() + (book?.speedLines() ?? [])
		config.list = openList.map {
			if let book { return book.list($0, title: look.title, artwork: look.artwork) }
			return $0 == Self.playlists ? playlistRows() : queueRows()
		}
		config.technicalLines = technicalInfo ? technicalLines() : nil
		if let parts = look.tint?.split(separator: ","), parts.count == 3 {
			let colors = RemoteTintRecord()
			colors.top = String(parts[0])
			colors.bottom = String(parts[1])
			colors.accent = String(parts[2])
			config.tint = colors
		}
		book?.fill(config, title: look.title)
		return config
	}
}
#endif
