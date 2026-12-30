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

		// mpv names no entry when a file is loaded or its position moves. A failed and is checked again: what mpv says
		// until A starts anew is about B, which it had gone on to, and would show A as playing.
		entries.replaced(by: 7, track: "a")
		entries.queued(8, track: "b")
		expect(entries.droppedFileOpen, false, "nothing started yet")
		entries.fileStarted(7)
		expect(entries.droppedFileOpen, false, "A's own events are its")
		entries.dropAll()
		entries.fileStarted(8)
		expect(entries.droppedFileOpen, true, "B's are no track's once the engine dropped it")
		entries.replaced(by: 9, track: "a")
		expect(entries.droppedFileOpen, true, "nor are they after the retry was asked for")
		entries.fileStarted(9)
		expect(entries.droppedFileOpen, false, "until the retried file starts")
		entries.dropAll()
		entries.fileStarted(nil)
		expect(entries.droppedFileOpen, false, "a start without an id is not a dropped one")

		print("PASS: audio entries (19 checks)")
	}
}
