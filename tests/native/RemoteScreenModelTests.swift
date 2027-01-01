import Foundation

// What the remote screen shows for each state of the TV (the design's table of states). Twin:
// RemoteScreenModelTest.kt.
@main
enum RemoteScreenModelTests {
	static var cases = 0

	static func check(_ ok: Bool, _ what: String) {
		cases += 1
		precondition(ok, what)
	}

	static func tv(_ phase: RemotePhase, connected: Bool = true, reconnecting: Bool = false) -> RemotePlaybackSnapshot {
		var snapshot = RemotePlaybackSnapshot.none
		snapshot.connected = connected
		snapshot.phase = phase
		snapshot.reconnecting = reconnecting
		snapshot.itemId = "episode-1"
		return snapshot
	}

	static func model(
		_ snapshot: RemotePlaybackSnapshot, hasNext: Bool = false, reduced: Bool = false, failure: String? = nil,
		canPlayHere: Bool = false, sawPlayback: Bool = true
	) -> RemoteScreenModel {
		RemoteScreenModel.of(
			snapshot, targetName: "Bench TV", hasNext: hasNext, reduced: reduced, failure: failure,
			canPlayHere: canPlayHere, sawPlayback: sawPlayback
		)
	}

	static func aPlayingTvLeavesEveryControlOn() {
		let screen = model(tv(.playing))
		check(screen.targetLabel == .name("Bench TV"), "aPlayingTvLeavesEveryControlOn: label")
		check(!screen.controlsDimmed, "aPlayingTvLeavesEveryControlOn: dimmed")
		check(screen.transportEnabled, "aPlayingTvLeavesEveryControlOn: transport")
		check(screen.seekEnabled, "aPlayingTvLeavesEveryControlOn: seek")
		check(!screen.barDimmed, "aPlayingTvLeavesEveryControlOn: bar")
		check(screen.trackMenusEnabled, "aPlayingTvLeavesEveryControlOn: track menus")
		check(!screen.playShowsSpinner, "aPlayingTvLeavesEveryControlOn: spinner")
		check(!screen.nextUpVisible, "aPlayingTvLeavesEveryControlOn: next up")
		check(screen.closes == nil, "aPlayingTvLeavesEveryControlOn: closes")
	}

	static func aLoadingTvSpinsInThePlayButton() {
		let screen = model(tv(.loading))
		check(screen.playShowsSpinner, "aLoadingTvSpinsInThePlayButton: spinner")
		check(screen.transportEnabled, "aLoadingTvSpinsInThePlayButton: transport")
		check(screen.seekEnabled, "aLoadingTvSpinsInThePlayButton: seek")
		check(!screen.barDimmed, "aLoadingTvSpinsInThePlayButton: bar")
		check(screen.closes == nil, "aLoadingTvSpinsInThePlayButton: closes")
	}

	static func aReconnectingTvDimsTheControlsAndSaysSo() {
		let screen = model(tv(.playing, reconnecting: true))
		check(screen.targetLabel == .reconnecting, "aReconnectingTvDimsTheControlsAndSaysSo: label")
		check(screen.controlsDimmed, "aReconnectingTvDimsTheControlsAndSaysSo: dimmed")
		check(!screen.transportEnabled, "aReconnectingTvDimsTheControlsAndSaysSo: transport")
		check(!screen.seekEnabled, "aReconnectingTvDimsTheControlsAndSaysSo: seek")
		check(!screen.trackMenusEnabled, "aReconnectingTvDimsTheControlsAndSaysSo: track menus")
		check(!screen.playShowsSpinner, "aReconnectingTvDimsTheControlsAndSaysSo: spinner")
		check(screen.closes == nil, "aReconnectingTvDimsTheControlsAndSaysSo: closes")
	}

	static func betweenTwoItemsTheBarAndTrackMenusAreInactive() {
		let screen = model(tv(.between))
		check(!screen.seekEnabled, "betweenTwoItemsTheBarAndTrackMenusAreInactive: seek")
		check(screen.barDimmed, "betweenTwoItemsTheBarAndTrackMenusAreInactive: bar")
		check(!screen.trackMenusEnabled, "betweenTwoItemsTheBarAndTrackMenusAreInactive: track menus")
		check(screen.playShowsSpinner, "betweenTwoItemsTheBarAndTrackMenusAreInactive: spinner")
		check(screen.transportEnabled, "betweenTwoItemsTheBarAndTrackMenusAreInactive: transport")
		check(screen.closes == nil, "betweenTwoItemsTheBarAndTrackMenusAreInactive: closes")
	}

	static func theEndOfTheListOffersTheNextEpisode() {
		let screen = model(tv(.ended), hasNext: true)
		check(screen.nextUpVisible, "theEndOfTheListOffersTheNextEpisode: next up")
		check(screen.closes == nil, "theEndOfTheListOffersTheNextEpisode: closes")
	}

	static func aFilmThatEndsClosesThePlayer() {
		let screen = model(tv(.ended), hasNext: false)
		check(!screen.nextUpVisible, "aFilmThatEndsClosesThePlayer: next up")
		check(screen.closes == .playbackEnded, "aFilmThatEndsClosesThePlayer: closes")
	}

	// A screen opened on a TV still on the end of the item before: that end is not this screen's.
	static func anEndTheScreenNeverSawPlayKeepsItOpen() {
		let alone = model(tv(.ended), sawPlayback: false)
		let withNext = model(tv(.ended), hasNext: true, sawPlayback: false)
		check(alone.closes == nil, "anEndTheScreenNeverSawPlayKeepsItOpen: closes")
		check(withNext.closes == nil, "anEndTheScreenNeverSawPlayKeepsItOpen: closes with next")
		check(!withNext.nextUpVisible, "anEndTheScreenNeverSawPlayKeepsItOpen: next up")
	}

	// The screen opens on the TV's state: its own item playing or paused then counts as seen, so its end during the
	// presentation closes the screen. A stale end, or a load, at the open does not.
	static func theScreenOpensHavingSeenWhatTheTvHolds() {
		let item = "episode-1"
		check(RemoteScreenModel.sawPlaybackAtOpen(tv(.playing), itemId: item), "theScreenOpensHavingSeen: playing")
		check(RemoteScreenModel.sawPlaybackAtOpen(tv(.paused), itemId: item), "theScreenOpensHavingSeen: paused")
		check(!RemoteScreenModel.sawPlaybackAtOpen(tv(.ended), itemId: item), "theScreenOpensHavingSeen: ended")
		check(!RemoteScreenModel.sawPlaybackAtOpen(tv(.loading), itemId: item), "theScreenOpensHavingSeen: loading")
		let ended = model(tv(.ended), sawPlayback: RemoteScreenModel.sawPlaybackAtOpen(tv(.playing), itemId: item))
		check(ended.closes == .playbackEnded, "theScreenOpensHavingSeen: an end during the presentation closes")
	}

	// A screen opened for film B while the TV still plays film A: A is not this screen's, its end keeps B's open.
	static func theScreenOpenedForAnotherItemHasNotSeenIt() {
		let seen = RemoteScreenModel.sawPlaybackAtOpen(tv(.playing), itemId: "film-b")
		check(!seen, "theScreenOpenedForAnotherItem: playing")
		check(!RemoteScreenModel.sawPlaybackAtOpen(tv(.playing), itemId: nil), "theScreenOpenedForAnotherItem: no item")
		check(model(tv(.ended), sawPlayback: seen).closes == nil, "theScreenOpenedForAnotherItem: A's end keeps it open")
	}

	static func theScreenSeesPlaybackOnceTheTvHoldsTheItem() {
		check(RemoteScreenModel.sawPlayback(before: false, phase: .playing), "theScreenSeesPlayback: playing")
		check(RemoteScreenModel.sawPlayback(before: false, phase: .paused), "theScreenSeesPlayback: paused")
		check(!RemoteScreenModel.sawPlayback(before: false, phase: .loading), "theScreenSeesPlayback: loading")
		check(!RemoteScreenModel.sawPlayback(before: false, phase: .ended), "theScreenSeesPlayback: ended")
		// A load that fails falls back to the end before: still not this screen's.
		check(!RemoteScreenModel.sawPlayback(before: false, phase: .none), "theScreenSeesPlayback: none")
		check(RemoteScreenModel.sawPlayback(before: true, phase: .ended), "theScreenSeesPlayback: kept")
	}

	// A new config for the item the TV holds already (JS followed it through its list): no phase change comes
	// before that item's end, so the screen counts it seen. Another item waits for its playback.
	static func aNewConfigForTheItemTheTvPlaysHasSeenItPlay() {
		check(RemoteScreenModel.sawPlaybackOnUpdate(itemId: "episode-1", snapshot: tv(.playing)), "onUpdate: playing")
		check(RemoteScreenModel.sawPlaybackOnUpdate(itemId: "episode-1", snapshot: tv(.paused)), "onUpdate: paused")
		check(!RemoteScreenModel.sawPlaybackOnUpdate(itemId: "episode-2", snapshot: tv(.playing)), "onUpdate: other")
		check(!RemoteScreenModel.sawPlaybackOnUpdate(itemId: "episode-1", snapshot: tv(.ended)), "onUpdate: ended")
		check(RemoteScreenModel.sawPlaybackOnUpdate(itemId: "episode-1", snapshot: tv(.loading)), "onUpdate: loading")
		check(!RemoteScreenModel.sawPlaybackOnUpdate(itemId: "episode-2", snapshot: tv(.loading)), "onUpdate: other loading")
		check(!RemoteScreenModel.sawPlaybackOnUpdate(itemId: nil, snapshot: tv(.playing)), "onUpdate: no item")
	}

	// A reduced config is built from what the TV holds now and carries no item id: playing, its end is this screen's.
	static func aReducedConfigHasSeenWhatTheTvPlays() {
		var foreign = tv(.playing)
		foreign.itemId = nil
		foreign.foreign = true
		var ended = foreign
		ended.phase = .ended
		var loading = foreign
		loading.phase = .loading
		check(RemoteScreenModel.sawPlaybackOnUpdate(itemId: nil, snapshot: foreign, reduced: true), "reduced: playing")
		check(RemoteScreenModel.sawPlaybackOnUpdate(itemId: nil, snapshot: tv(.paused), reduced: true), "reduced: paused")
		check(!RemoteScreenModel.sawPlaybackOnUpdate(itemId: nil, snapshot: ended, reduced: true), "reduced: ended")
		check(!RemoteScreenModel.sawPlaybackOnUpdate(itemId: nil, snapshot: loading, reduced: true), "reduced: loading")
	}

	// Stopped from the TV's remote or by a sender, once the screen saw it play: the screen closes. Not on a stop it
	// never saw play, nor over a failure, nor while the session comes back.
	static func aTvStoppedFromItsRemoteClosesThePlayer() {
		let what = "aTvStoppedFromItsRemoteClosesThePlayer"
		var stop = tv(.stopped)
		stop.stopRequested = true
		check(model(stop).closes == .remoteStopped, "\(what): closes")
		check(model(stop, sawPlayback: false).closes == nil, "\(what): never saw play")
		check(model(stop, failure: "Could not play there").closes == nil, "\(what): over a failure")
		stop.reconnecting = true
		check(model(stop).closes == nil, "\(what): reconnecting")
	}

	// R1: a TV stopped on an error keeps the screen for the failure band JS sends after the phase, then shows it with
	// Play here.
	static func aTvStoppedOnAnErrorKeepsTheScreenForItsFailure() {
		let what = "aTvStoppedOnAnErrorKeepsTheScreenForItsFailure"
		let waiting = model(tv(.stopped))
		let failed = model(tv(.stopped), failure: "Could not play there", canPlayHere: true)
		check(waiting.closes == nil && failed.closes == nil, "\(what): closes")
		check(failed.failure == "Could not play there" && failed.canPlayHere, "\(what): message and Play here")
		check(waiting.transportEnabled && !waiting.seekEnabled && !waiting.playShowsSpinner, "\(what): transport")
	}

	// What the screen of `itemId` has seen once the TV went through `statuses`, as the session follows them.
	static func seen(_ itemId: String?, _ statuses: RemotePlaybackSnapshot..., reduced: Bool = false) -> Bool {
		statuses.reduce(false) { RemoteScreenModel.sawPlayback(before: $0, itemId: itemId, snapshot: $1, reduced: reduced) }
	}

	// Only the screen's own item loading or playing counts as it follows the TV, or anything playing with the reduced
	// player; once seen it stays seen. The end of another item does not close the screen.
	static func theScreenSeesOnlyItsOwnItemPlay() {
		let what = "theScreenSeesOnlyItsOwnItemPlay"
		check(seen("episode-1", tv(.playing)), "\(what): its item")
		check(!seen("episode-2", tv(.playing), tv(.paused)), "\(what): another item")
		check(!seen(nil, tv(.playing)), "\(what): no item")
		check(seen(nil, tv(.paused), reduced: true), "\(what): reduced")
		check(seen("episode-1", tv(.playing), tv(.ended)), "\(what): kept")
		let otherEnd = seen("duel", tv(.playing), tv(.ended))
		check(model(tv(.ended), sawPlayback: otherEnd).closes == nil, "\(what): another item's end")
	}

	// Another item sent while the TV plays one: the screen opens on the item before, the load replaces it and the
	// receiver drops it as a Stop does. That stop is not this screen's: it stays for the failure and Play here (R1).
	static func aFailedSendOverAnotherItemKeepsTheScreenForItsFailure() {
		let what = "aFailedSendOverAnotherItemKeepsTheScreenForItsFailure"
		var dropped = tv(.stopped)
		dropped.stopRequested = true
		let sawPlayback = seen("duel", tv(.playing), tv(.loading), dropped)
		let failed = model(dropped, failure: "Could not play there", canPlayHere: true, sawPlayback: sawPlayback)
		check(model(dropped, sawPlayback: sawPlayback).closes == nil, "\(what): waits for its failure")
		check(failed.closes == nil && failed.canPlayHere, "\(what): message and Play here")
	}

	// The same send, loaded: the screen stays on the new item, which a stop from the TV then closes.
	static func aSendOverAnotherItemFollowsTheNewOne() {
		let what = "aSendOverAnotherItemFollowsTheNewOne"
		var next = tv(.playing)
		next.itemId = "episode-2"
		let sawPlayback = seen("episode-2", tv(.playing), tv(.loading), next)
		check(model(next, sawPlayback: sawPlayback).closes == nil, "\(what): stays")
		next.phase = .stopped
		next.stopRequested = true
		check(model(next, sawPlayback: sawPlayback).closes == .remoteStopped, "\(what): its stop closes")
	}

	// The same send, stopped from the TV while the new item loads, on a TV that played another or rested: the screen
	// closes as a stop during playback does.
	static func aStopWhileTheNewItemLoadsClosesThePlayer() {
		let what = "aStopWhileTheNewItemLoadsClosesThePlayer"
		var dropped = tv(.stopped)
		dropped.stopRequested = true
		var next = tv(.loading)
		next.itemId = "episode-2"
		let overAnother = seen("episode-2", tv(.playing), tv(.loading), dropped, next)
		let overRest = seen("episode-2", tv(.none), next)
		next.phase = .stopped
		next.stopRequested = true
		check(model(next, sawPlayback: overAnother).closes == .remoteStopped, "\(what): over another")
		check(model(next, sawPlayback: overRest).closes == .remoteStopped, "\(what): over a TV at rest")
	}

	// A send of the item the TV holds already, stopped or ended, loads under that item's id, so the screen counts it
	// seen. When that send fails, the stop or the end the TV shows is from before it: the screen stays for the failure
	// JS says, with Play here, as develop's notice said it.
	static func aFailedResendOfTheItemTheTvHoldsKeepsThePlayer() {
		let what = "aFailedResendOfTheItemTheTvHoldsKeepsThePlayer"
		var stopped = tv(.stopped)
		stopped.stopRequested = true
		let ended = tv(.ended)
		var stoppedAfter = stopped
		stoppedAfter.afterFailedLoad = true
		var endedAfter = ended
		endedAfter.afterFailedLoad = true
		check(model(stoppedAfter, sawPlayback: seen("episode-1", stopped, tv(.loading), stoppedAfter)).closes == nil, "\(what): stopped")
		check(model(endedAfter, sawPlayback: seen("episode-1", ended, tv(.loading), endedAfter)).closes == nil, "\(what): ended")
	}

	// A reduced screen opens on media the TV already plays, with no item id: that playback counts, so its end closes
	// the screen. The holder publishes no snapshot for the position, so no later playing state would arm it.
	static func aReducedScreenOpensHavingSeenWhatTheTvPlays() {
		var foreign = tv(.playing)
		foreign.itemId = nil
		foreign.foreign = true
		var ended = foreign
		ended.phase = .ended
		let seen = RemoteScreenModel.sawPlaybackAtOpen(foreign, itemId: nil, reduced: true)
		check(seen, "reducedAtOpen: playing")
		check(RemoteScreenModel.sawPlaybackAtOpen(tv(.paused), itemId: nil, reduced: true), "reducedAtOpen: paused")
		check(!RemoteScreenModel.sawPlaybackAtOpen(ended, itemId: nil, reduced: true), "reducedAtOpen: ended")
		check(!RemoteScreenModel.sawPlaybackAtOpen(tv(.playing), itemId: nil), "reducedAtOpen: a full config needs its item")
		check(model(ended, sawPlayback: seen).closes == .playbackEnded, "reducedAtOpen: the end closes the screen")
	}

	static func aFinishedConnectionClosesThePlayer() {
		// Whatever the TV last said, and with a next episode known: the connection is over.
		let screen = model(tv(.playing, connected: false), hasNext: true)
		check(screen.closes == .remoteEnded, "aFinishedConnectionClosesThePlayer: closes")
		check(!screen.nextUpVisible, "aFinishedConnectionClosesThePlayer: next up")
	}

	static func aFailureShowsItsMessage() {
		check(
			model(tv(.playing), failure: "Could not play there").failure == "Could not play there",
			"aFailureShowsItsMessage: playing"
		)
		check(
			model(tv(.stopped, reconnecting: true), failure: "Could not play there").failure == "Could not play there",
			"aFailureShowsItsMessage: whatever the rest"
		)
		check(model(tv(.playing)).failure == nil, "aFailureShowsItsMessage: none")
	}

	static func aReducedPlayerHasNoTrackMenus() {
		let screen = model(tv(.playing), reduced: true)
		check(!screen.trackMenusEnabled, "aReducedPlayerHasNoTrackMenus: track menus")
		check(screen.seekEnabled, "aReducedPlayerHasNoTrackMenus: seek")
		check(screen.transportEnabled, "aReducedPlayerHasNoTrackMenus: transport")
	}

	// Media our server does not know (PR 6): the title, the artwork, play, pause, both skips, the bar, the TV and the
	// volume; nothing that needs the item from the server, so no menu, no list, no next episode and no Play here.
	static func aReducedPlayerShowsOnlyTransportBarAndVolume() {
		let name = "aReducedPlayerShowsOnlyTransportBarAndVolume"
		let screen = model(tv(.playing), hasNext: true, reduced: true, failure: "Could not play there", canPlayHere: true)
		check(!screen.showsEpisodes, "\(name): episodes")
		check(!screen.showsTrackMenus, "\(name): track menus")
		check(!screen.showsMoreMenu, "\(name): more")
		check(!screen.showsPreviousNext, "\(name): previous and next")
		check(!screen.canPlayHere, "\(name): play here")
		check(screen.transportEnabled && screen.seekEnabled, "\(name): transport and bar")
		check(screen.targetLabel == .name("Bench TV"), "\(name): TV")
		// Its end offers nothing after it and closes the screen.
		let ended = model(tv(.ended), hasNext: true, reduced: true)
		check(!ended.nextUpVisible && ended.closes == .playbackEnded, "\(name): end")
	}

	static func aFullPlayerShowsEverything() {
		let name = "aFullPlayerShowsEverything"
		for snapshot in [tv(.playing), tv(.loading), tv(.playing, reconnecting: true)] {
			let screen = model(snapshot)
			// A TV that loads or reconnects rests the controls; it never takes them away.
			check(
				screen.showsEpisodes && screen.showsTrackMenus && screen.showsMoreMenu && screen.showsPreviousNext,
				"\(name): \(snapshot.phase)"
			)
		}
		check(model(tv(.stopped), failure: "Could not play there", canPlayHere: true).canPlayHere, "\(name): play here")
		check(model(tv(.ended), hasNext: true).nextUpVisible, "\(name): next up")
	}

	// Play here goes with a failure that offers it, never alone.
	static func aFailureOffersPlayHereOnlyWhenItSaysSo() {
		let what = "aFailureOffersPlayHereOnlyWhenItSaysSo"
		check(model(tv(.stopped), failure: "Could not play there", canPlayHere: true).canPlayHere, "\(what): offered")
		check(!model(tv(.stopped), failure: "Could not play there").canPlayHere, "\(what): not offered")
		check(!model(tv(.stopped), canPlayHere: true).canPlayHere, "\(what): no failure")
	}

	// Play here is the way out the failure offers: the segment skip waits while it is there, and is back with a
	// failure that offers nothing, or with none.
	static func theSkipWaitsWhilePlayHereIsOffered() {
		let what = "theSkipWaitsWhilePlayHereIsOffered"
		check(!model(tv(.playing), failure: "Could not play there", canPlayHere: true).showsSkip, "\(what): offered")
		check(model(tv(.playing), failure: "Could not play there").showsSkip, "\(what): not offered")
		check(model(tv(.playing)).showsSkip, "\(what): no failure")
	}

	// A failure stays until the TV loads again or plays again: a change into loading or playing, not a TV that was
	// already there when the failure came (a timed out load still loading).
	static func aFailureClearsWhenTheTvLoadsOrPlaysAgain() {
		let what = "aFailureClearsWhenTheTvLoadsOrPlaysAgain"
		check(RemoteScreenModel.failureClears(from: .stopped, to: .loading), "\(what): stopped to loading")
		check(RemoteScreenModel.failureClears(from: .paused, to: .playing), "\(what): paused to playing")
		check(RemoteScreenModel.failureClears(from: .loading, to: .playing), "\(what): loading to playing")
		check(RemoteScreenModel.failureClears(from: .none, to: .loading), "\(what): none to loading")
		check(!RemoteScreenModel.failureClears(from: .loading, to: .loading), "\(what): still loading")
		check(!RemoteScreenModel.failureClears(from: .playing, to: .playing), "\(what): still playing")
		check(!RemoteScreenModel.failureClears(from: .playing, to: .paused), "\(what): paused")
		check(!RemoteScreenModel.failureClears(from: .loading, to: .stopped), "\(what): stopped")
		check(!RemoteScreenModel.failureClears(from: .playing, to: .between), "\(what): between")
	}

	// Review 29: JS's failure for an engine error came back after the TV played again and stayed on. It carries the
	// mark of the error's moment: one the screen cleared since is late, one with no mark is a send's own.
	static func aFailureFromBeforeTheLastClearIsLate() {
		let what = "aFailureFromBeforeTheLastClearIsLate"
		var marks = RemoteFailureMarks()
		let mark = marks.current
		check(marks.accepts(mark), "\(what): the error's moment")
		marks.cleared()
		check(!marks.accepts(mark), "\(what): cleared since")
		check(marks.accepts(marks.current), "\(what): a later error")
		check(marks.accepts(nil), "\(what): a send's own")
	}

	static func theReasonsAreTheJsOnes() {
		check(RemoteClose.playbackEnded.reason == "playbackEnded", "theReasonsAreTheJsOnes: playbackEnded")
		check(RemoteClose.remoteEnded.reason == "remoteEnded", "theReasonsAreTheJsOnes: remoteEnded")
		check(RemoteClose.remoteStopped.reason == "remoteStopped", "theReasonsAreTheJsOnes: remoteStopped")
	}

	// A Play On device draws only what its capabilities have; a Cast receiver, without them, keeps every control.
	static func aPlayOnDeviceDrawsOnlyWhatItTakes() {
		let what = "aPlayOnDeviceDrawsOnlyWhatItTakes"
		let cast = model(tv(.playing))
		check(
			cast.showsSeek && cast.showsAudio && cast.showsSubtitles && cast.showsPreviousNext && !cast.controls.any,
			"\(what): cast"
		)
		var snapshot = tv(.playing)
		snapshot.capabilities = PlayOnCapabilities()
		let bare = model(snapshot)
		check(bare.transportEnabled && !bare.seekEnabled && !bare.showsSeek && !bare.showsSkip, "\(what): no seek")
		check(!bare.barDimmed, "\(what): the bar still shows where it is")
		check(!bare.showsPreviousNext && !bare.showsAudio && !bare.showsSubtitles && !bare.showsMoreMenu, "\(what): buttons")
		check(!bare.controls.any, "\(what): no panel")
		snapshot.capabilities = PlayOnCapabilities(seek: true, skip: true, navigate: true, message: true)
		let some = model(snapshot)
		check(some.seekEnabled && some.showsSeek && some.showsPreviousNext, "\(what): seek and skip")
		check(some.controls == RemoteControls(navigate: true, message: true) && some.controls.any, "\(what): panel")
		check(RemoteControls(snapshot.capabilities) == some.controls && !RemoteControls(nil).any, "\(what): from the device")
	}

	static func main() {
		aPlayOnDeviceDrawsOnlyWhatItTakes()
		aPlayingTvLeavesEveryControlOn()
		aLoadingTvSpinsInThePlayButton()
		aReconnectingTvDimsTheControlsAndSaysSo()
		betweenTwoItemsTheBarAndTrackMenusAreInactive()
		theEndOfTheListOffersTheNextEpisode()
		aFilmThatEndsClosesThePlayer()
		theScreenOpensHavingSeenWhatTheTvHolds()
		theScreenOpenedForAnotherItemHasNotSeenIt()
		anEndTheScreenNeverSawPlayKeepsItOpen()
		theScreenSeesPlaybackOnceTheTvHoldsTheItem()
		aNewConfigForTheItemTheTvPlaysHasSeenItPlay()
		aReducedConfigHasSeenWhatTheTvPlays()
		aTvStoppedFromItsRemoteClosesThePlayer()
		aTvStoppedOnAnErrorKeepsTheScreenForItsFailure()
		aFailedSendOverAnotherItemKeepsTheScreenForItsFailure()
		aSendOverAnotherItemFollowsTheNewOne()
		aStopWhileTheNewItemLoadsClosesThePlayer()
		aFailedResendOfTheItemTheTvHoldsKeepsThePlayer()
		theScreenSeesOnlyItsOwnItemPlay()
		aReducedScreenOpensHavingSeenWhatTheTvPlays()
		aFinishedConnectionClosesThePlayer()
		aFailureShowsItsMessage()
		aReducedPlayerHasNoTrackMenus()
		aFullPlayerShowsEverything()
		aReducedPlayerShowsOnlyTransportBarAndVolume()
		aFailureOffersPlayHereOnlyWhenItSaysSo()
		theSkipWaitsWhilePlayHereIsOffered()
		aFailureClearsWhenTheTvLoadsOrPlaysAgain()
		aFailureFromBeforeTheLastClearIsLate()
		theReasonsAreTheJsOnes()
		print("PASS: remote screen model (\(cases) cases)")
	}
}
