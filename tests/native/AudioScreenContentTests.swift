import Foundation

// What each place of the audio screen holds, from what JS sent: a button the output lacks is not drawn, one that
// cannot answer now is drawn dimmed. Twin of AudioScreenContentTest.kt: the same cases, names and values.
@main
enum AudioScreenContentTests {
	static var cases = 0

	static func check<T: Equatable>(_ got: T, _ expected: T, _ what: String) {
		cases += 1
		precondition(got == expected, "\(what): \(got)")
	}

	/// Music on the phone, everything offered and nothing lit.
	static func content(_ change: (inout AudioScreenInput) -> Void = { _ in }) -> AudioScreenContent {
		var input = AudioScreenInput(
			kind: "music", loading: false, durationSec: 240,
			capabilities: AudioCapabilities(
				shuffle: true, shuffleEnabled: true, repeatMode: true, favorite: true, queue: true, queueEdit: true,
				sleepTimer: true, speed: nil, bookmark: false, bookPanel: false, showsPreviousNext: true, canGoNext: true
			),
			shuffled: false, repeatMode: .off, favorite: false, sleepTimerLabel: nil, outputName: nil
		)
		change(&input)
		return AudioScreenContent.of(input)
	}

	static func musicOnThePhone() {
		let shown = content()
		check(
			shown.transport,
			[.shuffle(on: false, enabled: true), .previous(enabled: true), .play, .next(enabled: true), .repeatMode(.off)],
			"musicOnThePhone: transport"
		)
		check(shown.trailing, .favorite(on: false), "musicOnThePhone: trailing")
		check(shown.bottom, [.sleepTimer(on: false), .queue], "musicOnThePhone: bottom")
		check(shown.outputName, nil, "musicOnThePhone: output")
		check(shown.barNote, nil, "musicOnThePhone: note")
	}

	static func musicOnATvThatCannotEdit() {
		let shown = content {
			$0.capabilities.shuffleEnabled = false
			$0.capabilities.sleepTimer = false
			$0.outputName = "Salon"
		}
		check(shown.transport.first, .shuffle(on: false, enabled: false), "musicOnATvThatCannotEdit: shuffle")
		check(shown.bottom, [.queue], "musicOnATvThatCannotEdit: bottom")
		check(shown.outputName, "Salon", "musicOnATvThatCannotEdit: output")
	}

	static func theLastTrack() {
		let shown = content { $0.capabilities.canGoNext = false }
		check(shown.transport[3], .next(enabled: false), "theLastTrack: next")
		// The session starts the track again there.
		check(shown.transport[1], .previous(enabled: true), "theLastTrack: previous")
	}

	static func repeatOneWithARunningTimer() {
		let shown = content {
			$0.repeatMode = .one
			$0.sleepTimerLabel = "12:40"
		}
		check(shown.transport.last, .repeatMode(.one), "repeatOneWithARunningTimer: repeat")
		check(shown.bottom.first, .sleepTimer(on: true), "repeatOneWithARunningTimer: timer")
		// Each second of the timer leaves the content equal: it is published again for nothing else.
		check(
			shown,
			content {
				$0.repeatMode = .one
				$0.sleepTimerLabel = "12:39"
			},
			"repeatOneWithARunningTimer: a second later"
		)
	}

	static func aFavorite() {
		check(content { $0.favorite = true }.trailing, .favorite(on: true), "aFavorite")
	}

	static func whatTheOutputLacksIsNotDrawn() {
		let shown = content {
			$0.capabilities.favorite = false
			$0.capabilities.queue = false
			$0.capabilities.shuffle = false
			$0.capabilities.repeatMode = false
		}
		check(shown.trailing, nil, "whatTheOutputLacksIsNotDrawn: trailing")
		check(shown.bottom, [.sleepTimer(on: false)], "whatTheOutputLacksIsNotDrawn: bottom")
		check(
			shown.transport, [.previous(enabled: true), .play, .next(enabled: true)], "whatTheOutputLacksIsNotDrawn: transport"
		)
		check(
			content { $0.capabilities.showsPreviousNext = false }.transport,
			[.shuffle(on: false, enabled: true), .play, .repeatMode(.off)], "whatTheOutputLacksIsNotDrawn: neighbours"
		)
	}

	static func theScreenModel() {
		let loading = content {
			$0.loading = true
			$0.durationSec = 0
			$0.outputName = "Salon"
		}.screenModel
		var expected = RemoteScreenModel(
			targetLabel: .name("Salon"), controlsDimmed: false, transportEnabled: true, seekEnabled: false,
			trackMenusEnabled: false, showsEpisodes: false, showsTrackMenus: false, showsMoreMenu: true,
			showsPreviousNext: true, playShowsSpinner: true, nextUpVisible: false, failure: nil, canPlayHere: false,
			showsSkip: false, closes: nil
		)
		check(loading, expected, "theScreenModel: loading")
		expected.seekEnabled = true
		expected.playShowsSpinner = false
		check(content { $0.outputName = "Salon" }.screenModel, expected, "theScreenModel: with a duration")
	}

	static func main() {
		musicOnThePhone()
		musicOnATvThatCannotEdit()
		theLastTrack()
		repeatOneWithARunningTimer()
		aFavorite()
		whatTheOutputLacksIsNotDrawn()
		theScreenModel()
		print("PASS: audio screen content (\(cases) cases)")
	}
}
