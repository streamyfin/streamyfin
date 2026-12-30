import Foundation

/// Which track each mpv playlist entry plays. A load that replaces the list, or a stop, drops the entries it had, and
/// their events can still be on their way: mpv moves on to the next entry when one fails, while the engine replaces
/// the list to try the failed one again. Those events are no track's.
struct AudioEntries {
	private var tracks: [Int64: String] = [:]
	// mpv gives each entry an id unique for the life of its core: a dropped one never comes back.
	private var dropped: Set<Int64> = []
	private var lastStarted: Int64?

	subscript(entry: Int64) -> String? { tracks[entry] }

	/// A loadfile that replaced the list: every other entry is gone.
	mutating func replaced(by entry: Int64, track: String) {
		dropAll()
		tracks = [entry: track]
	}

	/// A file appended behind the one playing.
	mutating func queued(_ entry: Int64, track: String) {
		tracks[entry] = track
	}

	/// Every entry known so far is gone: a load starts, the player stops, or a replace gave no id.
	mutating func dropAll() {
		dropped.formUnion(tracks.keys)
		tracks = [:]
	}

	/// Whether an event comes from an entry a replace or a stop dropped. An id never seen (a replace that gave none)
	/// is not one: the failure of what that replace opened is still its track's.
	func isDropped(_ entry: Int64) -> Bool {
		dropped.contains(entry)
	}

	/// mpv started a file, whether it is a track's or not.
	mutating func fileStarted(_ entry: Int64?) {
		lastStarted = entry
	}

	/// Whether the last file mpv started was dropped since. A load done or a position names no entry: until another file
	/// starts, those are no track's either.
	var droppedFileOpen: Bool { lastStarted.map(isDropped) ?? false }
}
