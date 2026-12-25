#if DEBUG && os(iOS) && !targetEnvironment(macCatalyst)
import Foundation

/// The book AudioPlayerProbe plays: chapters of ten minutes, opened in the sixth. As the app does, it sends the chapter's
/// bar, and hears seeks in the chapter and skips in the book. Android: AudioBookProbe.kt.
final class ProbeBook {
	static let chapterSec: Double = 600
	/// How long the bookmark stays filled: AUDIO_PLAYER_BOOKMARK_SHOWN_MS.
	static let bookmarkMs: Double = 3_000
	private static let backSec: Double = 15
	private static let forwardSec: Double = 30
	private static let title = "Alice's Adventures in Wonderland"
	private static let author = "Lewis Carroll"
	private static let names = [
		"Down the Rabbit Hole", "The Pool of Tears", "A Caucus-Race and a Long Tale", "The Rabbit Sends in a Little Bill",
		"Advice from a Caterpillar", "Pig and Pepper", "A Mad Tea-Party", "The Queen's Croquet-Ground",
		"The Mock Turtle's Story", "The Lobster Quadrille", "Who Stole the Tarts?", "Alice's Evidence",
	]
	/// AUDIOBOOK_PLAYBACK_RATES (constants/Audiobooks.ts).
	private static let rates = [0.5, 0.75, 0.9, 1.0, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2.0, 2.5, 3.0]

	private static let id = "probe-book"
	private static let bookmarkAdd = "bookmark.add"
	/// Where its bookmarks are at first, in the book.
	private static let marks: [Double] = [252, 2_980, 3_125]
	/// BOOK_LISTS (utils/audioPlayer/audioPlayerList.ts).
	private static let panes = ["chapters", "bookmarks", "upNext"]

	private let count: Int
	private let panes: [(id: String, title: String)]
	/// In the book.
	private var position: Double
	private var rate = 1.25
	var bookmarked = false
	private var bookmarks: [(id: String, position: Double)] = []
	private var bookmarksMade = 0
	/// The books that wait.
	private var queue = [
		(id: "probe-book-2", title: "The War of the Worlds", author: "H. G. Wells"),
		(id: "probe-book-3", title: "A Christmas Carol", author: "Charles Dickens"),
	]

	init(chapters: Int, finished: Bool, bookmarks: Int, tabs: [String]?) {
		count = max(chapters, 1)
		panes = zip(Self.panes, tabs ?? ["Chapters", "Bookmarks", "Up next"]).map { (id: $0, title: $1) }
		position = finished ? Double(count) * Self.chapterSec : Double(min(5, count - 1)) * Self.chapterSec + 447
		for mark in Self.marks.prefix(max(bookmarks, 0)) where mark < durationSec { addBookmark(at: mark) }
	}

	private var durationSec: Double { Double(count) * Self.chapterSec }
	var chapter: Int { min(Int(position / Self.chapterSec), count - 1) }
	private var chapterStart: Double { Double(chapter) * Self.chapterSec }
	var inChapter: Double { position - chapterStart }

	/// One second later; false once the book is over.
	func tick() -> Bool {
		go(to: position + rate)
		return position < durationSec
	}

	private func addBookmark(at place: Double) {
		bookmarksMade += 1
		bookmarks.append((id: "mark-\(bookmarksMade)", position: place))
	}

	/// What moves in the book, or changes its speed or its lists; false for any other action.
	func apply(_ action: [String: Any]) -> Bool {
		switch action["type"] as? String {
		case "seek": go(to: chapterStart + (action["positionSec"] as? Double ?? inChapter))
		case "skip": go(to: position + (action["direction"] as? String == "back" ? -Self.backSec : Self.forwardSec))
		case "next": if chapter < count - 1 { position = chapterStart + Self.chapterSec }
		case "previous": go(to: chapterStart - Self.chapterSec)
		case "menu":
			guard let chosen = Self.rates.first(where: { Self.speedId($0) == action["id"] as? String }) else { return false }
			rate = chosen
		case "listPlay", "listMove", "listRemove": changeList(action)
		default: return false
		}
		return true
	}

	/// A book that waits is not opened: its line in the log is all there is of it.
	private func changeList(_ action: [String: Any]) {
		let id = action["id"] as? String
		switch (action["list"] as? String, action["type"] as? String) {
		case ("chapters", "listPlay"): id.flatMap(Double.init).map { go(to: $0 * Self.chapterSec) }
		case ("bookmarks", "listPlay"):
			if id == Self.bookmarkAdd { return addBookmark(at: position) }
			bookmarks.first { $0.id == id }.map { go(to: $0.position) }
		case ("bookmarks", "listRemove"): bookmarks.removeAll { $0.id == id }
		case ("upNext", "listRemove"): queue.removeAll { $0.id == id }
		case ("upNext", "listMove"):
			guard let from = action["from"] as? Int, let to = action["to"] as? Int else { return }
			// The first row is the book playing.
			queue.insert(queue.remove(at: from - 1), at: max(to - 1, 0))
		default: break
		}
	}

	/// The app's own are chapterList, bookmarkList and upNextList (utils/audioPlayer).
	func list(_ id: String, title: String?, artwork: String?) -> AudioPlayerListRecord {
		let list = AudioPlayerListRecord()
		list.id = id
		list.tabs = panes.map {
			let tab = AudioPlayerListTabRecord()
			(tab.id, tab.title) = $0
			return tab
		}
		list.title = panes.first { $0.id == id }?.title ?? ""
		switch id {
		case "bookmarks": fillBookmarks(list)
		case "upNext": fillUpNext(list, title: title, artwork: artwork)
		default: fillChapters(list)
		}
		list.total = list.rows.count
		return list
	}

	private func row(_ id: String, _ title: String, _ subtitle: String? = nil) -> AudioPlayerListRowRecord {
		let row = AudioPlayerListRowRecord()
		row.id = id
		row.title = title
		row.subtitle = subtitle
		return row
	}

	private func fillChapters(_ list: AudioPlayerListRecord) {
		let minutes = Int(durationSec / 60)
		list.caption = "\(count) chapters, \(minutes / 60) h \(minutes % 60) min"
		list.showsProgress = true
		list.currentId = "\(chapter)"
		list.rows = (0..<count).map {
			let row = row("\($0)", Self.name($0))
			row.number = "\($0 + 1)"
			row.trailing = "\(Int(Self.chapterSec / 60)) min"
			return row
		}
	}

	private func fillBookmarks(_ list: AudioPlayerListRecord) {
		list.caption = bookmarks.isEmpty ? nil : "\(bookmarks.count) bookmarks"
		list.emptyTitle = "No bookmarks yet"
		list.emptyText = "Mark a moment to come back to it later."
		list.editable = true
		list.reorder = false
		let add = AudioPlayerListActionRecord()
		add.id = Self.bookmarkAdd
		add.title = "Add a bookmark here"
		add.showsPosition = true
		list.action = add
		list.rows = bookmarks.map {
			let place = min(Int($0.position / Self.chapterSec), count - 1)
			let time = formatTime(($0.position - Double(place) * Self.chapterSec).rounded(.down))
			let row = count > 1 ? row($0.id, Self.name(place), "\(time) into chapter \(place + 1)") : row($0.id, time)
			row.icon = "bookmark"
			return row
		}
	}

	private func fillUpNext(_ list: AudioPlayerListRecord, title: String?, artwork: String?) {
		list.caption = queue.isEmpty ? nil : "\(queue.count) books"
		list.note = queue.isEmpty ? "No books queued. Add one from its menu." : nil
		list.editable = true
		list.currentId = Self.id
		list.currentLabel = "Now playing"
		list.nextLabel = "Up next"
		list.rows = [row(Self.id, title ?? Self.title, Self.author)] + queue.map { row($0.id, $0.title, $0.author) }
		list.rows.forEach { $0.imageUri = artwork }
	}

	private static func name(_ chapter: Int) -> String {
		names.indices.contains(chapter) ? names[chapter] : "Chapter \(chapter + 1)"
	}

	private func go(to target: Double) { position = min(max(target, 0), durationSec) }

	private static func speedId(_ rate: Double) -> String { "speed.\(String(format: "%g", rate))" }

	func speedLines() -> [AudioPlayerMenuLineRecord] {
		func line(_ id: String, _ label: String) -> AudioPlayerMenuLineRecord {
			let line = AudioPlayerMenuLineRecord()
			line.id = id
			line.group = AudioMenuGroup.speed.rawValue
			line.label = label
			return line
		}
		let title = line("speed.title", "Speed")
		title.role = "title"
		return [title] + Self.rates.map {
			let choice = line(Self.speedId($0), "\($0)×")
			choice.checked = $0 == rate
			return choice
		}
	}

	private var note: String {
		guard position < durationSec else { return "Finished" }
		let minutes = Int(((durationSec - position) / rate / 60).rounded())
		let left = minutes < 60 ? "\(minutes) min left" : "\(minutes / 60) h \(minutes % 60) min left"
		return "\(left) · \(Int((position / durationSec * 100).rounded()))%"
	}

	/// The book's own part of the config; the rest is what the probe sends for music.
	func fill(_ config: AudioPlayerConfigRecord, title: String?) {
		config.kind = "book"
		config.metadata?.itemId = Self.id
		config.metadata?.title = title ?? Self.title
		config.metadata?.subtitle = Self.author
		config.positionSec = inChapter
		config.durationSec = Self.chapterSec
		config.rate = rate
		config.ui.seekBackwardSec = Self.backSec
		config.ui.seekForwardSec = Self.forwardSec
		let fields = AudioPlayerBookRecord()
		if count > 1 {
			fields.chapterTitle = Self.name(chapter)
			fields.chapterCount = "\(chapter + 1) of \(count)"
		}
		fields.note = note
		fields.speedLabel = "\(rate)×"
		fields.speedOn = rate != 1
		fields.bookmarked = bookmarked
		config.book = fields
		let speeds = AudioRateRangeRecord()
		speeds.min = Self.rates.min() ?? 1
		speeds.max = Self.rates.max() ?? 1
		let offers = AudioPlayerCapabilitiesRecord()
		offers.sleepTimer = true
		offers.speed = speeds
		offers.bookmark = true
		offers.bookPanel = true
		offers.showsPreviousNext = count > 1
		offers.canGoNext = chapter < count - 1
		config.capabilities = offers
	}
}
#endif
