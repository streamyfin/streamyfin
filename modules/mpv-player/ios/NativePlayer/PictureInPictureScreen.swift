import Foundation

/// Where the player's screen is while its video plays in the picture in picture window, as Apple's own player does
/// it: the screen closes when the window opens over the app, and comes back when the viewer returns to the player.
/// `NativePlayerSession` moves the screen. Kept free of UIKit so `scripts/ios/test-picture-in-picture-screen.sh` can
/// run it on macOS.
struct PictureInPictureScreen {
	/// Closed for the window, the page it covered in its place.
	private(set) var isAway = false
	/// Counts the window's starts, so a late check on an earlier one does nothing.
	private(set) var start = 0
	private var windowIsOpen = false
	/// From AVKit's "will start" to its "did start", its failure, or the check that gave up on it.
	private var isOpening = false

	/// Whether the screen closes now, as AVKit starts opening the window: for the player's button, with the app on
	/// screen. Waiting for the window to be up left iOS's grey "playing in picture in picture" in view meanwhile.
	mutating func windowWillOpen(isRequested: Bool, appIsActive: Bool) -> Bool {
		start += 1
		isOpening = true
		guard isRequested, appIsActive, !isAway else { return false }
		isAway = true
		return true
	}

	/// Whether the screen closes now. Opened by going home, the window leaves it in place: nobody sees it, and the
	/// return to the app finds it there, in its own orientation. A screen already closed for the button stays away.
	mutating func windowOpened(appIsActive: Bool) -> Bool {
		isOpening = false
		windowIsOpen = true
		guard !isAway else { return false }
		isAway = appIsActive
		return appIsActive
	}

	/// Whether the screen comes back: it closed for a window that did not open, AVKit having failed to start it or
	/// never said it had. `start` is the one a late check was set for. Without the screen or the window, nothing
	/// would show the video still playing.
	mutating func windowFailedToOpen(start: Int? = nil) -> Bool {
		guard isOpening, start == nil || start == self.start else { return false }
		isOpening = false
		return isAway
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
