import Foundation

/// What the audio engine tells mpv: the volume of a track. The Kotlin twin
/// (AudioMpvTest.kt) pins the same values.
@main
enum AudioMpvTests {
	static func main() {
		// mpv's volume is cubic: at 50 it plays at an eighth of the level. A gain of -8 dB has to come out as -8 dB.
		for db in [0.0, -2.0, -8.0, -24.0] {
			let played = pow(AudioMpv.volume(gain: pow(10, db / 20)) / 100, 3)
			precondition(abs(20 * log10(played) - db) < 1e-9, "\(db) dB plays at \(20 * log10(played)) dB")
		}
		precondition(AudioMpv.volume(gain: 0) == 0)
		precondition(AudioMpv.volume(gain: 1) == 100)
		print("PASS: audio mpv volume")
	}
}
