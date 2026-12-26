import Foundation

/// What the audio engine tells mpv, apart from mpv itself. The Kotlin twin is android/.../audio/AudioMpv.kt.
enum AudioMpv {
	/// mpv's volume for a linear gain, 0 to 1: mpv cubes what it is given.
	static func volume(gain: Double) -> Double { cbrt(gain) * 100 }
}
