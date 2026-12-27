import Foundation

/// What the audio engine tells mpv, apart from mpv itself. The Kotlin twin is android/.../audio/AudioMpv.kt.
enum AudioMpv {
	/// How much of a stream mpv holds. Its own limits are 150 MiB ahead and 50 behind, made for video: hours of a
	/// book, fetched on the user's data. Ten minutes ahead ride out a cut; the sizes bound a lossless track.
	static let cacheOptions = [
		("cache-secs", "600"), ("demuxer-max-bytes", "32MiB"), ("demuxer-max-back-bytes", "8MiB"),
	]

	/// mpv's volume for a linear gain, 0 to 1: mpv cubes what it is given.
	static func volume(gain: Double) -> Double { cbrt(gain) * 100 }
}

/// Whether mpv computes a place in the next file it opens, or looks for it: FFmpeg reads an mp3 from its first byte to
/// find one. mpv reads the option as it opens a file, the next track's while this one plays, and drops what it opened
/// ahead when the option changes. So it is global, as an option of each file would change every time, and says the
/// next track's way only once the one before it is open. The Kotlin twin is in android/.../audio/AudioMpv.kt.
final class AudioFastSeek {
	static let option = "demuxer-lavf-o"

	private let set: (String) -> Void
	private var current = false
	private var next: Bool?
	private var phase = Phase.closed

	private enum Phase { case closed, started, open }

	init(set: @escaping (String) -> Void) { self.set = set }

	func load(_ fastSeek: Bool) {
		phase = .closed
		next = nil
		apply(fastSeek)
	}

	func queue(_ fastSeek: Bool?) {
		next = fastSeek
		if phase == .open, let fastSeek { apply(fastSeek) }
	}

	func closed() { phase = .closed }

	func started() { phase = .started }

	func loaded() {
		// Without a start: a file a load replaced, still on its way.
		guard phase == .started else { return }
		phase = .open
		if let next { apply(next) }
	}

	private func apply(_ fastSeek: Bool) {
		guard fastSeek != current else { return }
		current = fastSeek
		set(fastSeek ? "fflags=+fastseek" : "")
	}
}
