import Foundation

/// The audio engine's mpv playlist entries. When a track fails on a CA file that went stale, mpv moves on to the track
/// queued behind it, which fails the same way, while the engine replaces the list to try the first one again. The
/// queued entry's events arrive after the replace: they must not start or fail the track the retry loaded.
@main
enum AudioEntriesTests {
	static func expect<T: Equatable>(_ actual: T, _ expected: T, _ label: String) {
		precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
	}

	static func main() {
		var entries = AudioEntries()
		expect(entries.isDropped(1), false, "an entry never seen is not dropped")

		entries.replaced(by: 1, track: "a")
		entries.queued(2, track: "b")
		expect(entries[1], "a", "the loaded entry plays its track")
		expect(entries[2], "b", "the queued entry plays the next track")
		expect(entries.isDropped(2), false, "the queued entry's events are the next track's")

		// A failed on a stale CA file and mpv moved on to B; the retry replaces the list with A again, and B behind it.
		entries.replaced(by: 3, track: "a")
		entries.queued(4, track: "b")
		expect(entries[2], nil, "the replace dropped the queued entry")
		expect(entries.isDropped(2), true, "a dropped entry's start and failure are no track's")
		expect(entries.isDropped(1), true, "nor the first load's")
		expect(entries.isDropped(3), false, "the retried track's own events are its")
		expect(entries.isDropped(4), false, "and the track queued again keeps its")

		// A replace whose id could not be read, with a track queued behind it: what it opened keeps its failure.
		entries.dropAll()
		entries.queued(6, track: "c")
		expect(entries.isDropped(5), false, "an entry whose id was not read is not dropped")
		expect(entries.isDropped(4), true, "the entries before that replace are")

		entries.dropAll()
		expect(entries[6], nil, "a stop forgets every entry")
		expect(entries.isDropped(6), true, "and drops it")

		print("PASS: audio entries (13 checks)")
	}
}
