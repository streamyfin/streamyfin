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

/// Whether a user seek is taken. The scrubber shows the length from the start of
/// the open, but mpv refuses a seek until its playback is initialized, which it is
/// at FILE_LOADED (player/loadfile.c, cmd_seek in player/command.c), and does not
/// queue one: a target accepted earlier is dropped while the bar shows it. From
/// FILE_LOADED on, a seek works before the first frame shows too.
enum OpeningGate {
	/// `isRemote`: a Cast engine opens no file and guards its own seeks, and media another
	/// sender loaded never reports ready-to-seek. `inGroup`: a SyncPlay seek is a request to
	/// the server, and the group's answer waits for this player to be ready.
	static func canSeek(isLive: Bool, isRemote: Bool, inGroup: Bool, isFileLoaded: Bool) -> Bool {
		!isLive && (isRemote || inGroup || isFileLoaded)
	}
}
