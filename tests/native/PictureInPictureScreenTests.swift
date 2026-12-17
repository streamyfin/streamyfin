import Foundation

/// The player's screen while its video plays in the picture in picture window, on iPhone and iPad. AVKit tells the
/// window's own buttons apart this way: the one that returns to the app asks for the screen back, the close button
/// only stops.
@main
enum PictureInPictureScreenTests {
    static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
        precondition(condition, message())
    }

    /// The player's picture in picture button: the window opens over the app.
    static func openedByButton() -> PictureInPictureScreen {
        var screen = PictureInPictureScreen()
        _ = screen.windowWillOpen(isRequested: true, appIsActive: true)
        _ = screen.windowOpened(appIsActive: true)
        return screen
    }

    /// The button pressed, AVKit still opening the window.
    static func openingByButton() -> PictureInPictureScreen {
        var screen = PictureInPictureScreen()
        _ = screen.windowWillOpen(isRequested: true, appIsActive: true)
        return screen
    }

    /// Going home while the video plays: the window opens as the app leaves.
    static func openedByGoingHome() -> PictureInPictureScreen {
        var screen = PictureInPictureScreen()
        _ = screen.windowOpened(appIsActive: false)
        return screen
    }

    static func main() {
        // Opening
        var screen = PictureInPictureScreen()
        expect(!screen.isAway, "a player that just opened is on screen")
        expect(screen.windowOpened(appIsActive: true), "the button shows the page the player covered")
        expect(screen.isAway, "the screen is away while its video plays over the app")

        screen = PictureInPictureScreen()
        expect(!screen.windowOpened(appIsActive: false), "nobody sees the screen of an app left for the home screen")
        expect(!screen.isAway, "it is still there for the return to the app")

        // Leaving as AVKit starts: the page shows at once, without the screen's grey "playing in picture in picture".
        screen = PictureInPictureScreen()
        expect(screen.windowWillOpen(isRequested: true, appIsActive: true), "the button closes the screen as the window starts")
        expect(screen.isAway, "away while the window opens")
        expect(!screen.windowOpened(appIsActive: true), "closed once: the window that opens finds it gone")
        expect(screen.isAway, "still away with the window open")

        screen = openingByButton()
        expect(!screen.windowOpened(appIsActive: false), "nothing more to close for a window that opens as the app leaves")
        expect(screen.isAway, "the screen closed for the button stays away, for the window's return button")

        screen = PictureInPictureScreen()
        expect(!screen.windowWillOpen(isRequested: false, appIsActive: true), "AVKit's own start, going home, leaves the screen")
        expect(!screen.isAway, "in place for the return to the app")
        expect(!screen.windowOpened(appIsActive: false), "still there once the window is up")

        screen = PictureInPictureScreen()
        expect(!screen.windowWillOpen(isRequested: true, appIsActive: false), "pressed as the app left, the screen waits")

        // The window that never opens: the screen comes back, the playback and its position with it.
        screen = openingByButton()
        expect(!screen.windowClosed(isRestore: false), "a failed start does not close the player")
        expect(screen.windowFailedToOpen(), "AVKit failed to start: the screen comes back")
        screen.cameBack()
        expect(!screen.windowFailedToOpen(), "once")
        expect(screen.windowWillOpen(isRequested: true, appIsActive: true), "the button works again after a failed start")

        screen = openingByButton()
        let start = screen.start
        expect(screen.windowFailedToOpen(start: start), "AVKit never said the window opened: the screen comes back")
        screen.cameBack()
        expect(screen.windowOpened(appIsActive: true), "a window that opens late closes the screen then")
        expect(!screen.windowFailedToOpen(start: start), "the late check does nothing once the window opened")

        screen = openingByButton()
        let earlier = screen.start
        _ = screen.windowOpened(appIsActive: true)
        expect(!screen.windowFailedToOpen(start: earlier), "nothing to bring back once the window opened")
        screen.cameBack()
        _ = screen.windowClosed(isRestore: true)
        _ = screen.windowWillOpen(isRequested: true, appIsActive: true)
        expect(!screen.windowFailedToOpen(start: earlier), "a check left from an earlier start leaves the next one alone")
        expect(screen.isAway, "the next start goes on")

        screen = PictureInPictureScreen()
        _ = screen.windowWillOpen(isRequested: false, appIsActive: false)
        expect(screen.windowFailedToOpen(), "an automatic start can fail too")
        expect(!screen.isAway, "a screen that never left has nothing to come back from")

        screen = openingByButton()
        let pending = screen.start
        screen.cameBack()
        expect(screen.windowFailedToOpen(start: pending), "a Play brought the screen back before the timeout")
        expect(!screen.isAway, "the timeout need not restore the screen twice")
        expect(!screen.windowFailedToOpen(), "a late failure cannot finish the same attempt twice")

        // Coming back
        screen = openedByButton()
        screen.cameBack()
        expect(!screen.isAway, "shown again by the window's button, the app icon or a Play")
        expect(!screen.windowClosed(isRestore: true), "the player plays on full screen")
        expect(screen.windowWillOpen(isRequested: true, appIsActive: true), "the button works again after a return")

        screen = openedByGoingHome()
        expect(!screen.windowClosed(isRestore: true), "back from the home screen, the player plays on full screen")

        // Closing the window
        screen = openedByButton()
        expect(screen.windowClosed(isRestore: false), "the window's close button closes the player")
        expect(!screen.windowClosed(isRestore: false), "once")
        screen = openedByGoingHome()
        expect(screen.windowClosed(isRestore: false), "from the home screen too")

        screen = PictureInPictureScreen()
        expect(!screen.windowClosed(isRestore: false), "a window that failed to open leaves the player alone")

        // A screen that could not be shown again would leave a sound nothing on screen can stop.
        screen = openedByButton()
        expect(screen.windowClosed(isRestore: true), "no window and no screen: the player closes")

        print("PictureInPictureScreen tests passed")
    }
}
