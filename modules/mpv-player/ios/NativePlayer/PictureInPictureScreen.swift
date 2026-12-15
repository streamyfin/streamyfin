import Foundation

/// Where the player's screen is while its video plays in the picture in picture window, as Apple's own player does
/// it: the screen closes when the window opens over the app, and comes back when the viewer returns to the player.
/// `NativePlayerSession` moves the screen. Kept free of UIKit so `scripts/ios/test-picture-in-picture-screen.sh` can
/// run it on macOS.
struct PictureInPictureScreen {
	/// Closed for the window, the page it covered in its place.
	private(set) var isAway = false
	private var windowIsOpen = false

	/// Whether the screen closes now. Opened by going home, the window leaves it in place: nobody sees it, and the
	/// return to the app finds it there, in its own orientation.
	mutating func windowOpened(appIsActive: Bool) -> Bool {
		windowIsOpen = true
		isAway = appIsActive
		return appIsActive
	}

	mutating func cameBack() {
		isAway = false
	}

	/// Whether the player closes with the window: its close button is the only one that stops without asking for the
	/// screen. A window that never opened closes nothing, and a player that could not show its screen again would play
	/// on with nothing to stop it.
	mutating func windowClosed(isRestore: Bool) -> Bool {
		guard windowIsOpen else { return false }
		windowIsOpen = false
		return !isRestore || isAway
	}
}
