@main
enum MenuPressClaimTests {
	static func main() {
		var claim = MenuPressClaim()
		precondition(!claim.takesPress(closesPlayer: true),
		             "Menu closes the player while nothing asked for it")

		claim.request(true)
		precondition(claim.isRequested && claim.takesPress(closesPlayer: true),
		             "With the controls up, Menu goes to the player")
		precondition(!claim.takesPress(closesPlayer: false),
		             "Alone in its stack, React Native already hands the press to JavaScript")

		// JavaScript is stuck, or did not hide the controls: the request never goes away.
		claim.pressTaken()
		precondition(!claim.takesPress(closesPlayer: true), "The second Menu closes the player")
		claim.request(true)
		precondition(!claim.takesPress(closesPlayer: true),
		             "The same request sent again does not take a second press")

		claim.request(false)
		precondition(!claim.isRequested && !claim.takesPress(closesPlayer: true),
		             "With the controls hidden, Menu closes the player")

		claim.request(true)
		precondition(claim.takesPress(closesPlayer: true),
		             "Controls shown again take the next Menu")

		// The controls time out between the button going down and coming up.
		claim.request(false)
		claim.pressTaken()
		claim.request(true)
		precondition(claim.takesPress(closesPlayer: true),
		             "A press that ends after the controls hid does not use up the next one")

		print("Menu press claim: all checks passed")
	}
}
