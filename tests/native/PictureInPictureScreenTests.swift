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
        _ = screen.windowOpened(appIsActive: true)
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

        // Coming back
        screen = openedByButton()
        screen.cameBack()
        expect(!screen.isAway, "shown again by the window's button, the app icon or a Play")
        expect(!screen.windowClosed(isRestore: true), "the player plays on full screen")
        expect(screen.windowOpened(appIsActive: true), "the button works again after a return")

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
