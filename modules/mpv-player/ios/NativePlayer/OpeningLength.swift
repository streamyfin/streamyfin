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
