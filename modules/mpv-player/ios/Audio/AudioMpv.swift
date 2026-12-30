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
