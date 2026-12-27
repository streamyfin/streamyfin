import Foundation

/// The length the native player's scrubber shows while a stream opens
/// (modules/mpv-player/ios/NativePlayer/OpeningLength.swift). mpv reports the
/// file's own length only once its demuxer is open, seconds into a slow open;
/// meanwhile the time stays at the resume point, and a bar at 0% beside it read
/// as a jump to the start.
@main
enum OpeningLengthTests {
	static func expect(_ actual: Double, _ expected: Double, _ label: String) {
		precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
	}

	static func main() {
		expect(OpeningLength.value(sameItem: true, shown: 5400, hint: 5400, isLive: false), 5400,
		       "an audio track, a burned-in subtitle or a quality change keeps the length shown")
		expect(OpeningLength.value(sameItem: true, shown: 5400, hint: nil, isLive: false), 5400,
		       "a swap of the same item keeps its length even without the server's")
		expect(OpeningLength.value(sameItem: false, shown: 0, hint: 7200, isLive: false), 7200,
		       "a new item opens at the length the server gives it")
		expect(OpeningLength.value(sameItem: false, shown: 5400, hint: 1500, isLive: false), 1500,
		       "the next episode opens at its own length, not the last one's")
		expect(OpeningLength.value(sameItem: false, shown: 5400, hint: nil, isLive: false), 0,
		       "an item the server gives no length opens with none")
		expect(OpeningLength.value(sameItem: false, shown: 0, hint: .infinity, isLive: false), 0,
		       "a length that is not a number is none")
		expect(OpeningLength.value(sameItem: true, shown: 120, hint: 7200, isLive: true), 0,
		       "a live channel has no length")

		// The scrubber shows the length while the stream opens, but mpv takes no
		// seek before the file is loaded, and does not queue it.
		func gate(isLive: Bool = false, isRemote: Bool = false, inGroup: Bool = false, isFileLoaded: Bool = false) -> Bool {
			OpeningGate.canSeek(isLive: isLive, isRemote: isRemote, inGroup: inGroup, isFileLoaded: isFileLoaded)
		}
		precondition(!gate(), "a stream that is opening takes no seek, hint or not")
		precondition(gate(isFileLoaded: true), "a seek is taken once the file is loaded, before the first frame")
		precondition(gate(isRemote: true), "a remote engine seeks before any readiness")
		precondition(gate(inGroup: true), "a group member still opening asks the server for the group's seek")
		precondition(!gate(isLive: true, isRemote: true, inGroup: true, isFileLoaded: true), "a live channel takes no seek")
		print("OpeningLengthTests passed")
	}
}
