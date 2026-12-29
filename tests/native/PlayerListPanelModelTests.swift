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
			PlayerListRow(
				id: "r\($0)", title: "Track \($0)", subtitle: nil, imageUrl: nil, number: nil, icon: nil, trailing: nil, busy: nil,
				check: nil
			)
		}
	}

	static func queue(
		offset: Int = 0, count: Int = 11, total: Int = 11, first: Int = 0, current: String? = nil, editable: Bool = true,
		reorder: Bool = true, rows custom: [PlayerListRow]? = nil
	) -> PlayerList {
		PlayerList(
			id: "queue", title: "Queue", tabs: [], caption: nil, note: nil, emptyTitle: nil, emptyText: "Queue is empty",
			editable: editable, reorder: reorder, showsProgress: false, currentId: current,
			currentLabel: "Now playing", nextLabel: "Up next", offset: offset, total: total, first: first,
			rows: custom ?? rows(offset, count), action: nil, prompt: nil, error: nil
		)
	}

	/// One of a book's three lists, with twelve rows of its own: chapters0, chapters1...
	static func pane(_ id: String, current: String? = nil, showsProgress: Bool = false) -> PlayerList {
		PlayerList(
			id: id, title: id,
			tabs: [("chapters", "Chapters"), ("bookmarks", "Bookmarks"), ("upNext", "Up next")].map {
				PlayerListTab(id: $0.0, title: $0.1)
			},
			caption: nil, note: nil, emptyTitle: nil, emptyText: "", editable: false, reorder: true,
			showsProgress: showsProgress, currentId: current, currentLabel: nil, nextLabel: nil, offset: 0, total: 12, first: 0,
			rows: (0..<12).map {
				PlayerListRow(
					id: "\(id)\($0)", title: "Row \($0)", subtitle: nil, imageUrl: nil, number: nil, icon: nil, trailing: nil,
					busy: nil, check: nil
				)
			},
			action: nil, prompt: nil, error: nil
		)
	}

	/// Three playlists; `busy` and `check` are what the row r1 says.
	static func playlists(
		action: PlayerListActionRow? = nil, prompt: PlayerListPrompt? = nil, error: String? = nil, busy: String? = nil,
		check: String? = nil
	) -> PlayerList {
		PlayerList(
			id: "playlists", title: "Playlists", tabs: [], caption: nil, note: nil, emptyTitle: nil,
			emptyText: "No playlists found", editable: false, reorder: true, showsProgress: false, currentId: nil,
			currentLabel: nil, nextLabel: nil, offset: 0, total: 3, first: 0,
			rows: rows(0, 3).map {
				PlayerListRow(
					id: $0.id, title: $0.title, subtitle: nil, imageUrl: nil, number: nil, icon: nil, trailing: nil,
					busy: $0.id == "r1" ? busy : nil, check: $0.id == "r1" ? check : nil
				)
			},
			action: action, prompt: prompt, error: error
		)
	}

	static func prompt(busy: String? = nil) -> PlayerListPrompt {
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
		let action = PlayerListActionRow(id: "playlist.new", title: "Create new playlist", showsPosition: false)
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
		let busy = model(playlists(prompt: prompt(busy: "Loading...")))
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

	static func theFailureOrTheWaitOrTheCheckIsWhatIsTold() {
		let name = "theFailureOrTheWaitOrTheCheckIsWhatIsTold"
		let adding = "Loading..."
		let added = "Added to r1"
		let failed = "Failed to add to playlist"
		check(model(playlists()).announcement, nil, "\(name): nothing")
		check(model(playlists(busy: adding)).announcement, adding, "\(name): the wait of an add")
		check(
			model(playlists(prompt: prompt(busy: adding))).announcement, adding, "\(name): the wait of a new playlist"
		)
		check(model(playlists(check: added)).announcement, added, "\(name): the check")
		check(model(playlists(error: failed, check: added)).announcement, failed, "\(name): the failure first")
		check(model(nil).announcement, nil, "\(name): no list")
	}

	static func aTabAsksForItsPane() {
		let name = "aTabAsksForItsPane"
		var panel = model(pane("chapters"))
		check(panel.selectTab("bookmarks"), .open(list: "bookmarks", around: nil), "\(name): asked")
		check(panel.isShown, true, "\(name): still shown")
		check(panel.rows, pane("chapters").rows, "\(name): the same rows until the answer")
		panel.apply(pane("bookmarks"))
		check(panel.rows, pane("bookmarks").rows, "\(name): answered")
	}

	static func theTabShownAsksNothing() {
		check(model(pane("chapters")).selectTab("chapters"), nil, "theTabShownAsksNothing")
	}

	// A tab pressed, then the panel closed: the pane it asked for does not open it again.
	static func aPaneClosedByHandStaysClosed() {
		let name = "aPaneClosedByHandStaysClosed"
		var panel = model(pane("bookmarks"))
		check(panel.close(), .close(list: "bookmarks"), "\(name): asked")
		panel.apply(pane("chapters"))
		check(panel.isShown, false, "\(name): another pane")
		panel.apply(nil)
		panel.apply(pane("chapters"))
		check(panel.isShown, true, "\(name): opened again")
	}

	// The drag that closes the panel can start on a tab, which moves with the finger: its press lands after.
	static func aTabPressedOnceClosedAsksNothing() {
		let name = "aTabPressedOnceClosedAsksNothing"
		var panel = model(pane("chapters"))
		check(panel.close(), .close(list: "chapters"), "\(name): closed")
		check(panel.selectTab("bookmarks"), nil, "\(name): another pane")
		panel.apply(nil)
		panel.apply(pane("chapters"))
		check(panel.selectTab("bookmarks"), .open(list: "bookmarks", around: nil), "\(name): opened again")
	}

	static func aListThatDoesNotReorderOnlyRemoves() {
		let name = "aListThatDoesNotReorderOnlyRemoves"
		var fixed = model(queue(reorder: false))
		check(fixed.rows.contains { fixed.canMove($0) }, false, "\(name): move")
		check(fixed.rows.allSatisfy { fixed.canRemove($0) }, true, "\(name): remove")
		check(fixed.removesWithABin, true, "\(name): a bin")
		check(fixed.move(from: 1, to: 3), nil, "\(name): moved")
		let free = model(queue())
		check(free.canMove(free.rows[1]), true, "\(name): a queue moves")
		check(free.removesWithABin, false, "\(name): a queue has no bin")
	}

	static func onlyTheCurrentRowShowsProgress() {
		let name = "onlyTheCurrentRowShowsProgress"
		func shown(_ list: PlayerList) -> [String] {
			let panel = model(list)
			return panel.rows.filter { panel.showsProgress(on: $0) }.map(\.id)
		}
		check(shown(pane("chapters", current: "chapters5", showsProgress: true)), ["chapters5"], "\(name): asked for")
		check(shown(pane("chapters", current: "chapters5")), [], "\(name): not asked for")
	}

	static func onlyAQueueNamesItsTv() {
		check(model(queue(editable: false)).namesOutput, true, "onlyAQueueNamesItsTv: a queue it holds")
		check(model(pane("chapters")).namesOutput, false, "onlyAQueueNamesItsTv: a pane")
		check(model(queue()).namesOutput, false, "onlyAQueueNamesItsTv: a queue that changes")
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
		theFailureOrTheWaitOrTheCheckIsWhatIsTold()
		aTabAsksForItsPane()
		theTabShownAsksNothing()
		aPaneClosedByHandStaysClosed()
		aTabPressedOnceClosedAsksNothing()
		aListThatDoesNotReorderOnlyRemoves()
		onlyTheCurrentRowShowsProgress()
		onlyAQueueNamesItsTv()
		anActionReadsAsTheContractSaysIt()
		print("PASS: player list panel model (\(cases) cases)")
	}
}
