/// Whether the player takes the Apple TV's next Menu press, or leaves it to
/// UIKit, which closes the player without telling JavaScript. No UIKit here, so
/// the standalone check runs it (tests/native/MenuPressClaimTests.swift).
struct MenuPressClaim {
	/// JavaScript has the controls on screen, and wants Menu to hide them.
	private(set) var isRequested = false
	/// One press per request: if JavaScript is stuck and leaves the controls up,
	/// the second Menu closes the player.
	private var isSpent = false

	mutating func request(_ requested: Bool) {
		// Cleared both ways: the controls can hide while the button is down, and
		// the press is then taken after its request ended.
		if requested != isRequested { isSpent = false }
		isRequested = requested
	}

	/// - Parameter closesPlayer: whether UIKit would close the player on this
	///   press. When it would not, React Native hands it to JavaScript itself.
	func takesPress(closesPlayer: Bool) -> Bool {
		isRequested && !isSpent && closesPlayer
	}

	mutating func pressTaken() {
		isSpent = true
	}
}
