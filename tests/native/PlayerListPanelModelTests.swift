import Foundation

// What the list panel shows and what each gesture sends, from the list JS published. Twin of
// PlayerListPanelModelTest.kt: the same cases, names and values.
@main
enum PlayerListPanelModelTests {
	static var cases = 0

	static func check<T: Equatable>(_ got: T, _ expected: T, _ what: String) {
		cases += 1
		precondition(got == expected, "\(what): \(got)")
	}

	/// `count` rows named after their index in the whole list: r0, r1...
	static func rows(_ offset: Int, _ count: Int) -> [PlayerListRow] {
		(offset..<offset + count).map {
			PlayerListRow(id: "r\($0)", title: "Track \($0)", subtitle: nil, imageUrl: nil, trailing: nil, check: nil)
		}
	}

	static func queue(
		offset: Int = 0, count: Int = 11, total: Int = 11, first: Int = 0, current: String? = nil, editable: Bool = true,
		rows custom: [PlayerListRow]? = nil
	) -> PlayerList {
		PlayerList(
			id: "queue", title: "Queue", caption: nil, note: nil, emptyText: "Queue is empty", editable: editable,
			currentId: current, currentLabel: "Now playing", nextLabel: "Up next", offset: offset, total: total, first: first,
			rows: custom ?? rows(offset, count), action: nil, prompt: nil, error: nil
		)
	}

	/// Three playlists; `check` is what the row r1 says.
	static func playlists(
		action: PlayerListActionRow? = nil, prompt: PlayerListPrompt? = nil, error: String? = nil, check: String? = nil
	) -> PlayerList {
		PlayerList(
			id: "playlists", title: "Playlists", caption: nil, note: nil, emptyText: "No playlists found", editable: false,
			currentId: nil, currentLabel: nil, nextLabel: nil, offset: 0, total: 3, first: 0,
			rows: rows(0, 3).map {
				PlayerListRow(
					id: $0.id, title: $0.title, subtitle: nil, imageUrl: nil, trailing: nil, check: $0.id == "r1" ? check : nil
				)
			},
			action: action, prompt: prompt, error: error
		)
	}

	static func prompt(busy: Bool = false) -> PlayerListPrompt {
		PlayerListPrompt(
			title: "Create playlist", value: "Track 0", placeholder: "Playlist name", confirm: "Create", cancel: "Back",
			error: nil, busy: busy
		)
	}

	static func model(_ list: PlayerList?) -> PlayerListPanelModel {
		var model = PlayerListPanelModel()
		model.apply(list)
		return model
	}

	static func aPublishedListIsShown() {
		var panel = PlayerListPanelModel()
		check(panel.isShown, false, "aPublishedListIsShown: before")
		panel.apply(queue())
		check(panel.isShown, true, "aPublishedListIsShown: published")
		panel.apply(nil)
		check(panel.isShown, false, "aPublishedListIsShown: taken away")
	}

	static func aClosedListStaysClosedUntilJsAnswers() {
		var panel = model(queue())
		check(panel.close(), .close(list: "queue"), "aClosedListStaysClosedUntilJsAnswers: asked")
		check(panel.isShown, false, "aClosedListStaysClosedUntilJsAnswers: closed")
		panel.apply(queue())
		check(panel.isShown, false, "aClosedListStaysClosedUntilJsAnswers: the same list again")
		panel.apply(nil)
		check(panel.isShown, false, "aClosedListStaysClosedUntilJsAnswers: answered")
		panel.apply(queue())
		check(panel.isShown, true, "aClosedListStaysClosedUntilJsAnswers: opened again")
	}

	static func closingTwiceAsksOnce() {
		var panel = model(queue())
		_ = panel.close()
		check(panel.close(), nil, "closingTwiceAsksOnce")
	}

	static func aMoveShowsAtOnceInWholeListIndexes() {
		var panel = model(queue(offset: 2300, count: 400, total: 5000))
		check(
			panel.move(from: 10, to: 12), .move(list: "queue", from: 2310, to: 2312),
			"aMoveShowsAtOnceInWholeListIndexes: asked"
		)
		check(panel.rows[12].id, "r2310", "aMoveShowsAtOnceInWholeListIndexes: shown")
	}

	static func theAnswerReplacesTheDraggedOrder() {
		var panel = model(queue(offset: 2300, count: 400, total: 5000))
		_ = panel.move(from: 10, to: 12)
		let answer = Array(rows(2300, 400).reversed())
		panel.apply(queue(offset: 2300, count: 400, total: 5000, rows: answer))
		check(panel.rows, answer, "theAnswerReplacesTheDraggedOrder")
	}

	static func aMoveNobodyAnsweredGoesBack() {
		var panel = model(queue(offset: 2300, count: 400, total: 5000))
		_ = panel.move(from: 10, to: 12)
		panel.dropDraggedOrder()
		check(panel.rows, rows(2300, 400), "aMoveNobodyAnsweredGoesBack")
	}

	static func aMoveToTheSamePlaceAsksNothing() {
		var panel = model(queue())
		check(panel.move(from: 3, to: 3), nil, "aMoveToTheSamePlaceAsksNothing")
	}

	static func aReadOnlyListChangesNothing() {
		var panel = model(queue(editable: false))
		check(panel.rows.contains { panel.canMove($0) || panel.canRemove($0) }, false, "aReadOnlyListChangesNothing: rows")
		check(panel.move(from: 1, to: 3), nil, "aReadOnlyListChangesNothing: move")
	}

	static func theCurrentRowStaysWhereItIs() {
		let panel = model(queue(current: "r3"))
		for (index, free) in [(2, true), (3, false), (4, true)] {
			check(panel.canMove(panel.rows[index]), free, "theCurrentRowStaysWhereItIs: move r\(index)")
			check(panel.canRemove(panel.rows[index]), free, "theCurrentRowStaysWhereItIs: remove r\(index)")
		}
	}

	static func theLabelsFollowTheCurrentRow() {
		func labels(_ panel: PlayerListPanelModel) -> [String] {
			panel.rows.compactMap { row in panel.label(above: row).map { "\(row.id) \($0)" } }
		}
		var panel = model(queue(current: "r3"))
		check(labels(panel), ["r3 Now playing", "r4 Up next"], "theLabelsFollowTheCurrentRow: published")
		_ = panel.move(from: 6, to: 4)
		check(labels(panel), ["r3 Now playing", "r6 Up next"], "theLabelsFollowTheCurrentRow: moved")
	}

	static func itOpensTwoRowsBeforeTheCurrentOne() {
		check(model(queue(current: "r3")).scrollTarget(), "r1", "itOpensTwoRowsBeforeTheCurrentOne: r3")
		check(model(queue(current: "r1")).scrollTarget(), "r0", "itOpensTwoRowsBeforeTheCurrentOne: r1")
		check(model(queue(current: "r99")).scrollTarget(), nil, "itOpensTwoRowsBeforeTheCurrentOne: outside")
	}

	static func anEdgeAsksOnceForWhatLiesBeyond() {
		let window = queue(offset: 2300, count: 400, total: 5000)
		var panel = model(window)
		check(panel.edge(visible: 365), .open(list: "queue", around: 2665), "anEdgeAsksOnceForWhatLiesBeyond: below")
		check(panel.edge(visible: 366), nil, "anEdgeAsksOnceForWhatLiesBeyond: again")
		var other = model(window)
		check(other.edge(visible: 30), .open(list: "queue", around: 2330), "anEdgeAsksOnceForWhatLiesBeyond: above")
	}

	static func theListsOwnEndsAskNothing() {
		var top = model(queue(offset: 0, count: 400, total: 5000))
		check(top.edge(visible: 0), nil, "theListsOwnEndsAskNothing: top")
		var bottom = model(queue(offset: 4600, count: 400, total: 5000))
		check(bottom.edge(visible: 399), nil, "theListsOwnEndsAskNothing: bottom")
	}

	// The queue starts on the track playing (825): nothing above it is asked for.
	static func theTopEdgeStopsAtTheFirstRowShown() {
		var fixed = model(queue(offset: 2300, count: 400, total: 5000, first: 2300))
		check(fixed.edge(visible: 30), nil, "theTopEdgeStopsAtTheFirstRowShown: at the first")
		var below = model(queue(offset: 2300, count: 400, total: 5000, first: 2000))
		check(
			below.edge(visible: 30), .open(list: "queue", around: 2330), "theTopEdgeStopsAtTheFirstRowShown: past the first"
		)
	}

	static func nothingLandsAboveAFixedFirstRow() {
		var panel = model(queue(current: "r0"))
		check(panel.move(from: 3, to: 0), nil, "nothingLandsAboveAFixedFirstRow: above")
		check(panel.rows, rows(0, 11), "nothingLandsAboveAFixedFirstRow: unchanged")
		check(panel.move(from: 3, to: 1), .move(list: "queue", from: 3, to: 1), "nothingLandsAboveAFixedFirstRow: under it")
	}

	static func aNewWindowCanAskAgain() {
		var panel = model(queue(offset: 2300, count: 400, total: 5000))
		_ = panel.edge(visible: 365)
		panel.apply(queue(offset: 2465, count: 400, total: 5000))
		check(panel.edge(visible: 370), .open(list: "queue", around: 2835), "aNewWindowCanAskAgain")
	}

	static func theActionRowPlaysItsId() {
		let action = PlayerListActionRow(id: "playlist.new", title: "Create new playlist")
		check(
			model(playlists(action: action)).pressAction(), .play(list: "playlists", id: "playlist.new"),
			"theActionRowPlaysItsId: pressed"
		)
		check(model(playlists()).pressAction(), nil, "theActionRowPlaysItsId: none")
	}

	static func aBlankNameIsNotSent() {
		let panel = model(playlists(prompt: prompt()))
		check(panel.canSubmit(""), false, "aBlankNameIsNotSent: empty")
		check(panel.canSubmit("   "), false, "aBlankNameIsNotSent: spaces")
		check(panel.submit("   "), nil, "aBlankNameIsNotSent: sent")
		check(panel.canSubmit("Road trip"), true, "aBlankNameIsNotSent: a name")
	}

	static func aNameIsSentTrimmed() {
		check(
			model(playlists(prompt: prompt())).submit("  Road trip "), .submit(list: "playlists", text: "Road trip"),
			"aNameIsSentTrimmed"
		)
	}

	static func aBusyPromptSendsNothing() {
		let busy = model(playlists(prompt: prompt(busy: true)))
		check(busy.canSubmit("Road trip"), false, "aBusyPromptSendsNothing: can")
		check(busy.submit("Road trip"), nil, "aBusyPromptSendsNothing: sent")
		check(model(playlists()).submit("Road trip"), nil, "aBusyPromptSendsNothing: no prompt")
	}

	static func leavingThePromptAsksForTheRows() {
		check(
			model(playlists(prompt: prompt())).leavePrompt(), .open(list: "playlists", around: nil),
			"leavingThePromptAsksForTheRows: left"
		)
		check(model(playlists()).leavePrompt(), nil, "leavingThePromptAsksForTheRows: no prompt")
	}

	static func theFailureOrTheCheckIsWhatIsTold() {
		let name = "theFailureOrTheCheckIsWhatIsTold"
		let added = "Added to r1"
		let failed = "Failed to add to playlist"
		check(model(playlists()).announcement, nil, "\(name): nothing")
		check(model(playlists(check: added)).announcement, added, "\(name): the check")
		check(model(playlists(error: failed, check: added)).announcement, failed, "\(name): the failure first")
		check(model(nil).announcement, nil, "\(name): no list")
	}

	static func anActionReadsAsTheContractSaysIt() {
		let bodies: [(PlayerListAction, [String: Any])] = [
			(.open(list: "queue", around: nil), ["type": "listOpen", "list": "queue"]),
			(.open(list: "queue", around: 2665), ["type": "listOpen", "list": "queue", "around": 2665]),
			(.close(list: "queue"), ["type": "listClose", "list": "queue"]),
			(.play(list: "queue", id: "r1"), ["type": "listPlay", "list": "queue", "id": "r1"]),
			(.move(list: "queue", from: 2310, to: 2312), ["type": "listMove", "list": "queue", "from": 2310, "to": 2312]),
			(.remove(list: "queue", id: "r1"), ["type": "listRemove", "list": "queue", "id": "r1"]),
			(.submit(list: "playlists", text: "Road trip"), ["type": "listSubmit", "list": "playlists", "text": "Road trip"]),
		]
		for (action, body) in bodies {
			check(action.body as NSDictionary, body as NSDictionary, "anActionReadsAsTheContractSaysIt")
		}
	}

	static func main() {
		aPublishedListIsShown()
		aClosedListStaysClosedUntilJsAnswers()
		closingTwiceAsksOnce()
		aMoveShowsAtOnceInWholeListIndexes()
		theAnswerReplacesTheDraggedOrder()
		aMoveNobodyAnsweredGoesBack()
		aMoveToTheSamePlaceAsksNothing()
		aReadOnlyListChangesNothing()
		theCurrentRowStaysWhereItIs()
		theLabelsFollowTheCurrentRow()
		itOpensTwoRowsBeforeTheCurrentOne()
		anEdgeAsksOnceForWhatLiesBeyond()
		theListsOwnEndsAskNothing()
		theTopEdgeStopsAtTheFirstRowShown()
		nothingLandsAboveAFixedFirstRow()
		aNewWindowCanAskAgain()
		theActionRowPlaysItsId()
		aBlankNameIsNotSent()
		aNameIsSentTrimmed()
		aBusyPromptSendsNothing()
		leavingThePromptAsksForTheRows()
		theFailureOrTheCheckIsWhatIsTold()
		anActionReadsAsTheContractSaysIt()
		print("PASS: player list panel model (\(cases) cases)")
	}
}
