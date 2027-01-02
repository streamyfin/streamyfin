import Foundation

/// What the audio engine tells mpv: how much of a stream it holds, and the volume of a track. The Kotlin twin
/// (AudioMpvTest.kt) pins the same values.
@main
enum AudioMpvTests {
	static func main() {
		// mpv holds 150 MiB ahead by default: hours of a book, in memory and on the user's data.
		let options = Dictionary(uniqueKeysWithValues: AudioMpv.cacheOptions)
		precondition(options == ["cache-secs": "600", "demuxer-max-bytes": "32MiB", "demuxer-max-back-bytes": "8MiB"], "\(options)")

		// mpv's volume is cubic: at 50 it plays at an eighth of the level. A gain of -8 dB has to come out as -8 dB.
		for db in [0.0, -2.0, -8.0, -24.0] {
			let played = pow(AudioMpv.volume(gain: pow(10, db / 20)) / 100, 3)
			precondition(abs(20 * log10(played) - db) < 1e-9, "\(db) dB plays at \(20 * log10(played)) dB")
		}
		precondition(AudioMpv.volume(gain: 0) == 0)
		precondition(AudioMpv.volume(gain: 1) == 100)

		// Each step is what mpv was told by then, "" being its own way.
		var told: [String] = []
		func fast(_ steps: (AudioFastSeek) -> Void) -> [String] {
			told = []
			steps(AudioFastSeek { told.append($0) })
			return told
		}
		let on = "fflags=+fastseek"
		// Never said: a file nobody vouched for keeps the exact seek.
		precondition(fast { $0.load(false); $0.started(); $0.loaded() } == [])
		// The same for the next one: said once, or mpv drops what it opened ahead.
		precondition(fast { $0.load(true); $0.started(); $0.loaded(); $0.queue(true); $0.started(); $0.loaded() } == [on])
		// The next one gets its own, and only once the playing one is open.
		precondition(fast { $0.load(true); $0.queue(false); precondition(told == [on]); $0.started(); $0.loaded() } == [on, ""])
		precondition(fast { $0.load(false); $0.started(); $0.loaded(); $0.queue(true) } == [on])
		// Queued while the one before it still opens.
		precondition(fast { $0.load(false); $0.started(); $0.loaded(); $0.started(); $0.queue(true); precondition(told == []); $0.started(); $0.loaded() } == [on])
		// The next one asked for as the playing one ends: mpv is opening the one between them.
		precondition(fast { $0.load(false); $0.started(); $0.loaded(); $0.queue(false); $0.closed(); $0.queue(true) } == [])
		// A cut file opens again its own way, even when the file mpv moved on to says it is loaded first.
		precondition(fast {
			$0.load(false); $0.started(); $0.loaded(); $0.queue(true); $0.closed()
			$0.load(false); $0.queue(true); $0.loaded(); precondition(told == [on, ""])
			$0.started(); $0.loaded()
		} == [on, "", on])
		// A load over a queued one, and nothing left behind.
		precondition(fast { $0.load(true); $0.started(); $0.loaded(); $0.queue(false); $0.load(true); $0.started(); $0.loaded() } == [on, "", on])
		// A next track that seeks another way waits for the file before it: mpv can open it before the engine reads that
		// this one is loaded, and it would keep the wrong way for good.
		let seek = AudioFastSeek { _ in }
		seek.load(true)
		precondition(!seek.queue(false), "given to mpv while the file before it opens")
		precondition(seek.queue(true) && seek.queue(nil), "held for nothing")
		seek.started()
		precondition(!seek.queue(false))
		seek.loaded()
		precondition(seek.queue(false), "held once the file is open")
		seek.closed()
		precondition(!seek.queue(true))
		print("PASS: audio mpv options, volume and mp3 seek")
	}
}
