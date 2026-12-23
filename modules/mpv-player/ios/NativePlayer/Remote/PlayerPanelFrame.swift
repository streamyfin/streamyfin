import Foundation

/// Where a player's screen stands (JS: PlayerScreenPlace): over everything, or beside the page on a couched iPad.
enum PlayerScreenPlace: String {
	case panel
	case fullScreen
}

/// The panel's place in the window, in points from its left edge.
struct PlayerPanelFrame: Equatable {
	let x: Double
	let y: Double
	let width: Double
	let height: Double

	/// Under the status bar, on the side the language ends on, as the page beside it counts.
	static func of(width: Double, height: Double, safeTop: Double, rightToLeft: Bool) -> PlayerPanelFrame {
		let margin = PlayerConstants.panelMargin
		let panel = PlayerConstants.panelWidth
		return PlayerPanelFrame(
			x: rightToLeft ? margin : width - panel - margin, y: safeTop, width: panel, height: height - safeTop - margin
		)
	}

	/// How far aside the panel waits, out of a window `windowWidth` wide, before it slides in from the nearest edge.
	func slideIn(windowWidth: Double) -> Double {
		x + width / 2 > windowWidth / 2 ? windowWidth - x : -(x + width)
	}

	/// The place a close asks for instead of closing: the chevron, or the drag, of a screen opened from the panel.
	static func closeAsks(reason: String, closesToPanel: Bool) -> PlayerScreenPlace? {
		reason == "closeButton" && closesToPanel ? .panel : nil
	}
}
