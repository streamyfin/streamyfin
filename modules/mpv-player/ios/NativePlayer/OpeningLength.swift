import Foundation

/// The length the scrubber shows while a stream opens, before the player has
/// read the file's own: mpv reports it only once the demuxer is open, seconds
/// into a slow open, while the time already stays at the resume point
/// (MpvPlaybackStart). A bar at 0% beside that time read as a jump to the start.
enum OpeningLength {
	/// `sameItem`: a swap of the item already playing (an audio track, a burned-in
	/// subtitle, a quality), which keeps the length shown. Another item opens at
	/// the length the server gives it (`hint`), none when it gives none. A live
	/// channel has no length.
	static func value(sameItem: Bool, shown: Double, hint: Double?, isLive: Bool) -> Double {
		if isLive { return 0 }
		if sameItem { return shown }
		guard let hint, hint.isFinite, hint > 0 else { return 0 }
		return hint
	}
}

/// Whether the current load's file has opened, which a user seek waits for.
/// The scrubber shows the length from the start of the open, but mpv refuses a
/// seek until its playback is initialized, which it is at FILE_LOADED
/// (player/loadfile.c sets playback_initialized just before that event, and
/// cmd_seek in player/command.c rejects while it is unset), and does not queue
/// one: a target accepted earlier is dropped while the bar shows it. From
/// FILE_LOADED on, a seek works before the first frame shows too.
struct OpeningGate {
	private(set) var isFileLoaded = false

	/// A stream swap, of the same item too: the new load opens again.
	mutating func reload() {
		isFileLoaded = false
	}

	/// The engine's ready-to-seek, which the renderer reports at FILE_LOADED.
	/// Later loading, for a seek or a stall, leaves it as it was.
	mutating func fileLoaded() {
		isFileLoaded = true
	}

	/// A remote engine (Cast) opens no file and guards its own seeks, and media another
	/// sender loaded never reports ready-to-seek, so the gate applies to a local engine only.
	func canSeek(isLive: Bool, isRemote: Bool) -> Bool {
		!isLive && (isRemote || isFileLoaded)
	}
}
