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
	private static let names = [
		"Down the Rabbit-Hole", "The Pool of Tears", "A Caucus-Race and a Long Tale", "The Rabbit Sends in a Little Bill",
		"Advice from a Caterpillar", "Pig and Pepper", "A Mad Tea-Party", "The Queen's Croquet-Ground",
		"The Mock Turtle's Story", "The Lobster Quadrille", "Who Stole the Tarts?", "Alice's Evidence",
	]
	/// AUDIOBOOK_PLAYBACK_RATES (constants/Audiobooks.ts).
	private static let rates = [0.5, 0.75, 0.9, 1.0, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2.0, 2.5, 3.0]

	private let count: Int
	/// In the book.
	private var position: Double
	private var rate = 1.25
	var bookmarked = false

	init(chapters: Int, finished: Bool) {
		count = max(chapters, 1)
		position = finished ? Double(count) * Self.chapterSec : Double(min(5, count - 1)) * Self.chapterSec + 447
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

	/// What moves in the book or changes its speed; false for any other action.
	func apply(_ action: [String: Any]) -> Bool {
		switch action["type"] as? String {
		case "seek": go(to: chapterStart + (action["positionSec"] as? Double ?? inChapter))
		case "skip": go(to: position + (action["direction"] as? String == "back" ? -Self.backSec : Self.forwardSec))
		case "next": if chapter < count - 1 { position = chapterStart + Self.chapterSec }
		case "previous": go(to: chapterStart - Self.chapterSec)
		case "menu":
			guard let chosen = Self.rates.first(where: { Self.speedId($0) == action["id"] as? String }) else { return false }
			rate = chosen
		default: return false
		}
		return true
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
		config.metadata?.itemId = "probe-book"
		config.metadata?.title = title ?? "Alice's Adventures in Wonderland"
		config.metadata?.subtitle = "Lewis Carroll"
		config.positionSec = inChapter
		config.durationSec = Self.chapterSec
		config.rate = rate
		config.ui.seekBackwardSec = Self.backSec
		config.ui.seekForwardSec = Self.forwardSec
		let fields = AudioPlayerBookRecord()
		if count > 1 {
			fields.chapterTitle = Self.names.indices.contains(chapter) ? Self.names[chapter] : "Chapter \(chapter + 1)"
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
