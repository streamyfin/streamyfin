import Foundation

// Where the player's panel stands on a couched iPad, and what the chevron of a screen opened from it asks.
@main
enum PlayerPanelFrameTests {
	static var cases = 0

	static func check(_ ok: Bool, _ what: String) {
		cases += 1
		precondition(ok, what)
	}

	static func frame(_ width: Double, _ height: Double, _ safeTop: Double, rightToLeft: Bool = false) -> PlayerPanelFrame {
		PlayerPanelFrame.of(width: width, height: height, safeTop: safeTop, rightToLeft: rightToLeft)
	}

	static func itStandsAtTheRightUnderTheStatusBar() {
		check(frame(1210, 834, 32) == PlayerPanelFrame(x: 800, y: 32, width: 400, height: 792), "itStandsAtTheRightUnderTheStatusBar")
	}

	static func aSmallIpadKeepsTheSameWidth() {
		check(frame(1133, 744, 24) == PlayerPanelFrame(x: 723, y: 24, width: 400, height: 710), "aSmallIpadKeepsTheSameWidth")
	}

	static func aLargeIpadGetsATallerPanel() {
		check(frame(1366, 1024, 32) == PlayerPanelFrame(x: 956, y: 32, width: 400, height: 982), "aLargeIpadGetsATallerPanel")
	}

	static func aRightToLeftPanelStandsAtTheLeft() {
		check(
			frame(1210, 834, 32, rightToLeft: true) == PlayerPanelFrame(x: 10, y: 32, width: 400, height: 792),
			"aRightToLeftPanelStandsAtTheLeft"
		)
	}

	static func itComesInFromItsOwnSide() {
		check(frame(1210, 834, 32).slideIn(windowWidth: 1210) == 410, "itComesInFromItsOwnSide: from the right")
		check(frame(1210, 834, 32, rightToLeft: true).slideIn(windowWidth: 1210) == -410, "itComesInFromItsOwnSide: from the left")
	}

	static func theChevronOfAnExpandedScreenAsksForThePanel() {
		check(
			PlayerPanelFrame.closeAsks(reason: "closeButton", closesToPanel: true) == .panel,
			"theChevronOfAnExpandedScreenAsksForThePanel"
		)
	}

	static func anyOtherCloseCloses() {
		check(PlayerPanelFrame.closeAsks(reason: "closeButton", closesToPanel: false) == nil, "anyOtherCloseCloses: a plain chevron")
		check(PlayerPanelFrame.closeAsks(reason: "programmatic", closesToPanel: true) == nil, "anyOtherCloseCloses: asked by JS")
		check(PlayerPanelFrame.closeAsks(reason: "remoteEnded", closesToPanel: true) == nil, "anyOtherCloseCloses: the TV is gone")
	}

	static func main() {
		itStandsAtTheRightUnderTheStatusBar()
		aSmallIpadKeepsTheSameWidth()
		aLargeIpadGetsATallerPanel()
		aRightToLeftPanelStandsAtTheLeft()
		itComesInFromItsOwnSide()
		theChevronOfAnExpandedScreenAsksForThePanel()
		anyOtherCloseCloses()
		print("PASS: player panel frame (\(cases) cases)")
	}
}
