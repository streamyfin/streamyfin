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
	static func content(
		showsLoading: Bool = false, _ change: (inout AudioScreenInput) -> Void = { _ in }
	) -> AudioScreenContent {
		var input = AudioScreenInput(
			kind: "music", loading: false, durationSec: 240,
			capabilities: AudioCapabilities(
				shuffle: true, shuffleEnabled: true, repeatMode: true, favorite: true, queue: true, queueEdit: true,
				sleepTimer: true, speed: nil, bookmark: false, bookPanel: false, showsPreviousNext: true, canGoNext: true
			),
			shuffled: false, repeatMode: .off, favorite: false, sleepTimerLabel: nil, outputName: nil
		)
		change(&input)
		return AudioScreenContent.of(input, showsLoading: showsLoading)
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
		let loading = content(showsLoading: true) {
			$0.loading = true
			$0.durationSec = 0
			$0.outputName = "Salon"
		}.screenModel
		var expected = RemoteScreenModel(
			targetLabel: .name("Salon"), controlsDimmed: false, transportEnabled: true, seekEnabled: false, barDimmed: true,
			trackMenusEnabled: false, showsEpisodes: false, showsTrackMenus: false, showsMoreMenu: true,
			showsPreviousNext: true, playShowsSpinner: true, nextUpVisible: false, failure: nil, canPlayHere: false,
			showsSkip: false, closes: nil
		)
		check(loading, expected, "theScreenModel: loading")
		expected.seekEnabled = true
		expected.barDimmed = false
		expected.playShowsSpinner = false
		check(content { $0.outputName = "Salon" }.screenModel, expected, "theScreenModel: with a duration")
	}

	/// A choice of one button's menu, with nothing special about it.
	static func line(_ id: String, _ group: AudioMenuGroup, isTitle: Bool = false) -> AudioMenuLine {
		AudioMenuLine(
			id: id, group: group, label: id, isTitle: isTitle, icon: nil, checked: false, enabled: true,
			destructive: false, separatorBefore: false
		)
	}

	static func theMenuLinesGoToTheirButton() {
		let shown = content {
			$0.menu = [
				line("speed.1", .speed), line("playNext", .more), line("sleep.off", .sleepTimer), line("speed.2", .speed),
				line("sleep.5", .sleepTimer), line("addToQueue", .more),
			]
		}
		check(shown.more.lines.map(\.id), ["playNext", "addToQueue"], "theMenuLinesGoToTheirButton: more")
		check(shown.sleepTimer.lines.map(\.id), ["sleep.off", "sleep.5"], "theMenuLinesGoToTheirButton: timer")
		check(shown.speed.lines.map(\.id), ["speed.1", "speed.2"], "theMenuLinesGoToTheirButton: speed")
	}

	static func aTitleLineIsTheMenusHeading() {
		let shown = content {
			$0.menu = [line("sleep.title", .sleepTimer, isTitle: true), line("sleep.off", .sleepTimer)]
		}
		check(
			shown.sleepTimer, AudioButtonMenu(title: "sleep.title", lines: [line("sleep.off", .sleepTimer)]),
			"aTitleLineIsTheMenusHeading"
		)
	}

	static func aMenuWithoutLinesIsEmpty() {
		let shown = content()
		let empty = AudioButtonMenu(title: nil, lines: [])
		check([shown.more, shown.sleepTimer, shown.speed], [empty, empty, empty], "aMenuWithoutLinesIsEmpty")
	}

	static func aReconnectingTvDimsTheControls() {
		for reconnecting in [true, false] {
			let model = content(showsLoading: reconnecting) {
				$0.outputName = "Salon"
				$0.loading = reconnecting
				$0.reconnecting = reconnecting
			}.screenModel
			let name = "aReconnectingTvDimsTheControls: \(reconnecting)"
			check(model.targetLabel, reconnecting ? .reconnecting : .name("Salon"), "\(name) target")
			check(model.controlsDimmed, reconnecting, "\(name) dimmed")
			check(model.transportEnabled, !reconnecting, "\(name) transport")
			check(model.seekEnabled, !reconnecting, "\(name) seek")
			check(model.barDimmed, reconnecting, "\(name) bar")
			check(model.playShowsSpinner, false, "\(name) spinner")
		}
	}

	static func reconnectingChangesNothingElse() {
		let steady = content { $0.outputName = "Salon" }
		let shown = content {
			$0.outputName = "Salon"
			$0.reconnecting = true
		}
		check(shown.transport, steady.transport, "reconnectingChangesNothingElse: transport")
		check(shown.trailing, steady.trailing, "reconnectingChangesNothingElse: trailing")
		check(shown.bottom, steady.bottom, "reconnectingChangesNothingElse: bottom")
	}

	/// The book of the mockups on the phone, everything offered: its sixth chapter, at 1.25.
	static func book(
		showsLoading: Bool = false, _ change: (inout AudioScreenInput) -> Void = { _ in }
	) -> AudioScreenContent {
		var input = AudioScreenInput(
			kind: "book", loading: false, durationSec: 600,
			capabilities: AudioCapabilities(
				shuffle: false, shuffleEnabled: false, repeatMode: false, favorite: false, queue: false, queueEdit: false,
				sleepTimer: true, speed: AudioRateRange(min: 0.5, max: 3), bookmark: true, bookPanel: true,
				showsPreviousNext: true, canGoNext: true
			),
			shuffled: false, repeatMode: .off, favorite: false, sleepTimerLabel: nil, outputName: nil,
			book: AudioBookInput(
				chapterTitle: "Pig and Pepper", chapterCount: "6 of 12", note: "1 h 15 min left · 44%", speedLabel: "1.25×",
				speedOn: true, bookmarked: false
			)
		)
		change(&input)
		return AudioScreenContent.of(input, showsLoading: showsLoading)
	}

	static func aBookOnThePhone() {
		let shown = book()
		check(
			shown.transport, [.previous(enabled: true), .seekBack, .play, .seekForward, .next(enabled: true)],
			"aBookOnThePhone: transport"
		)
		check(shown.trailing, .bookmark(on: false), "aBookOnThePhone: trailing")
		check(shown.bottom, [.speed(label: "1.25×", on: true), .sleepTimer(on: false), .bookPanel], "aBookOnThePhone: bottom")
		check(shown.chapterLine, AudioChapterLine(title: "Pig and Pepper", count: "6 of 12"), "aBookOnThePhone: chapter")
		check(shown.barNote, "1 h 15 min left · 44%", "aBookOnThePhone: note")
		check(shown.barAtSpeed, true, "aBookOnThePhone: speed of the bar")
		check(shown.skipsByAction, true, "aBookOnThePhone: skips")
	}

	static func aBookOfOneChapter() {
		let shown = book {
			$0.capabilities.showsPreviousNext = false
			$0.book?.chapterTitle = nil
			$0.book?.chapterCount = nil
		}
		check(shown.transport, [.seekBack, .play, .seekForward], "aBookOfOneChapter: transport")
		check(shown.chapterLine, nil, "aBookOfOneChapter: chapter")
	}

	static func aFinishedBook() {
		let shown = book {
			$0.capabilities.canGoNext = false
			$0.book?.note = "Finished"
		}
		check(shown.transport.last, .next(enabled: false), "aFinishedBook: next")
		check(shown.transport.first, .previous(enabled: true), "aFinishedBook: previous")
		check(shown.barNote, "Finished", "aFinishedBook: note")
	}

	static func aBookmarkJustAdded() {
		let shown = book {
			$0.sleepTimerLabel = "29 min"
			$0.book?.bookmarked = true
		}
		check(shown.trailing, .bookmark(on: true), "aBookmarkJustAdded: bookmark")
		check(shown.bottom[1], .sleepTimer(on: true), "aBookmarkJustAdded: timer")
	}

	static func theBookmarkSaysWhetherItIsSet() {
		for (on, name) in [(false, "Add a bookmark here"), (true, "Bookmark added")] {
			check(
				AudioScreenContent.bookmarkName(on: on, add: "Add a bookmark here", added: "Bookmark added"), name,
				"theBookmarkSaysWhetherItIsSet: \(on)"
			)
		}
	}

	static func aSpeedOfOne() {
		let shown = book {
			$0.book?.speedLabel = "1.0×"
			$0.book?.speedOn = false
		}
		check(shown.bottom.first, .speed(label: "1.0×", on: false), "aSpeedOfOne")
	}

	static func aBookOnATvWithoutSpeedOrTimer() {
		let shown = book {
			$0.capabilities.speed = nil
			$0.capabilities.sleepTimer = false
			$0.outputName = "Salon"
		}
		check(shown.bottom, [.bookPanel], "aBookOnATvWithoutSpeedOrTimer: bottom")
		check(shown.outputName, "Salon", "aBookOnATvWithoutSpeedOrTimer: output")
	}

	static func aBookOnAReconnectingTv() {
		let steady = book { $0.outputName = "Salon" }
		let shown = book {
			$0.outputName = "Salon"
			$0.reconnecting = true
		}
		check(shown.screenModel.targetLabel, .reconnecting, "aBookOnAReconnectingTv: target")
		check(shown.screenModel.controlsDimmed, true, "aBookOnAReconnectingTv: dimmed")
		check(shown.screenModel.transportEnabled, false, "aBookOnAReconnectingTv: transport answers")
		check(shown.screenModel.seekEnabled, false, "aBookOnAReconnectingTv: bar answers")
		check(shown.transport, steady.transport, "aBookOnAReconnectingTv: transport")
		check(shown.trailing, steady.trailing, "aBookOnAReconnectingTv: trailing")
		check(shown.bottom, steady.bottom, "aBookOnAReconnectingTv: bottom")
		check(shown.chapterLine, steady.chapterLine, "aBookOnAReconnectingTv: chapter")
	}

	// A seek is refused from the start of a load; the grey bar and the ring wait until it has lasted.
	static func whatLoadsHoldsItsBar() {
		for (name, of) in [("book", book), ("music", content)] {
			for (loading, shows) in [(false, false), (true, false), (true, true)] {
				let model = of(shows) { $0.loading = loading }.screenModel
				let what = "whatLoadsHoldsItsBar: \(name) \(loading) \(shows)"
				check(model.seekEnabled, !loading, "\(what) answers")
				check(model.barDimmed, shows, "\(what) bar")
				check(model.playShowsSpinner, shows, "\(what) spinner")
				check(model.transportEnabled, true, "\(what) transport")
			}
		}
	}

	// Nothing to seek in, whatever loads.
	static func aTrackWithNoLengthDimsItsBar() {
		check(content { $0.durationSec = 0 }.screenModel.barDimmed, true, "aTrackWithNoLengthDimsItsBar")
	}

	static func whatStandsForAMissingArtwork() {
		check(content().emptyArtwork, .music, "whatStandsForAMissingArtwork: music")
		check(book().emptyArtwork, .book, "whatStandsForAMissingArtwork: book")
	}

	static func aBookWithoutItsFields() {
		let shown = book { $0.book = nil }
		check(
			shown.transport, [.previous(enabled: true), .seekBack, .play, .seekForward, .next(enabled: true)],
			"aBookWithoutItsFields: transport"
		)
		check(shown.trailing, .bookmark(on: false), "aBookWithoutItsFields: trailing")
		check(shown.bottom, [.sleepTimer(on: false), .bookPanel], "aBookWithoutItsFields: bottom")
		check(shown.chapterLine, nil, "aBookWithoutItsFields: chapter")
		check(shown.barNote, nil, "aBookWithoutItsFields: note")
	}

	static func musicHasNoneOfIt() {
		let shown = content()
		check(shown.chapterLine, nil, "musicHasNoneOfIt: chapter")
		check(shown.barAtSpeed, false, "musicHasNoneOfIt: speed of the bar")
		check(shown.skipsByAction, false, "musicHasNoneOfIt: skips")
	}

	static func theTimeLeftCountsAtTheSpeed() {
		let book = AudioBarTimes(note: nil, atSpeed: true)
		check(book.remaining(positionSec: 300, durationSec: 600, speed: 1.5), 200, "theTimeLeftCountsAtTheSpeed: at 1.5")
		for speed in [0, -1, Double.nan, .infinity] {
			check(
				book.remaining(positionSec: 300, durationSec: 600, speed: speed), 300, "theTimeLeftCountsAtTheSpeed: at \(speed)"
			)
		}
		check(book.remaining(positionSec: 700, durationSec: 600, speed: 1.5), 0, "theTimeLeftCountsAtTheSpeed: past the end")
		check(
			AudioBarTimes(note: nil, atSpeed: false).remaining(positionSec: 300, durationSec: 600, speed: 1.5), 300,
			"theTimeLeftCountsAtTheSpeed: music"
		)
	}

	static func main() {
		musicOnThePhone()
		musicOnATvThatCannotEdit()
		theLastTrack()
		repeatOneWithARunningTimer()
		aFavorite()
		whatTheOutputLacksIsNotDrawn()
		theScreenModel()
		theMenuLinesGoToTheirButton()
		aTitleLineIsTheMenusHeading()
		aMenuWithoutLinesIsEmpty()
		aReconnectingTvDimsTheControls()
		reconnectingChangesNothingElse()
		aBookOnThePhone()
		aBookOfOneChapter()
		aFinishedBook()
		aBookmarkJustAdded()
		theBookmarkSaysWhetherItIsSet()
		aSpeedOfOne()
		aBookOnATvWithoutSpeedOrTimer()
		aBookOnAReconnectingTv()
		whatLoadsHoldsItsBar()
		aTrackWithNoLengthDimsItsBar()
		whatStandsForAMissingArtwork()
		aBookWithoutItsFields()
		musicHasNoneOfIt()
		theTimeLeftCountsAtTheSpeed()
		print("PASS: audio screen content (\(cases) cases)")
	}
}
