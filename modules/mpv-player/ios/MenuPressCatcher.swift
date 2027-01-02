#if os(tvOS)
import UIKit

/// Takes the Menu presses MenuPressClaim grants, ahead of the navigation
/// controller that would close the player.
final class MenuPressCatcher: NSObject, UIGestureRecognizerDelegate {
	var onPress: (() -> Void)?

	private var claim = MenuPressClaim()
	private weak var screen: UIViewController?
	private lazy var recognizer: UITapGestureRecognizer = {
		let recognizer = UITapGestureRecognizer(target: self, action: #selector(menuPressed))
		recognizer.allowedPressTypes = [NSNumber(value: UIPress.PressType.menu.rawValue)]
		recognizer.delegate = self
		return recognizer
	}()

	func request(_ requested: Bool, from view: UIView) {
		claim.request(requested)
		attach(from: view)
	}

	/// Called again when the view enters or leaves the window. A press goes to the
	/// focused button and the views around it. The video is beside that button, so
	/// the recognizer goes on the screen that holds both.
	///
	/// Once on, it stays until the view leaves the window, and the claim alone
	/// refuses presses: taken off as the controls time out with the button down, it
	/// would leave the release to UIKit, which closes the player.
	func attach(from view: UIView) {
		let isWanted = view.window != nil && (claim.isRequested || screen != nil)
		let wanted = isWanted ? Self.screen(around: view) : nil
		guard wanted !== screen else { return }
		recognizer.view?.removeGestureRecognizer(recognizer)
		wanted?.view.addGestureRecognizer(recognizer)
		screen = wanted
	}

	func gestureRecognizer(
		_ gestureRecognizer: UIGestureRecognizer, shouldReceive press: UIPress
	) -> Bool {
		claim.takesPress(closesPlayer: closesPlayer)
	}

	@objc private func menuPressed() {
		claim.pressTaken()
		onPress?()
	}

	/// The player page sits alone in a stack of its own, inside the app's: any
	/// stack around it with a page to go back to closes it.
	private var closesPlayer: Bool {
		guard let screen else { return false }
		return sequence(first: screen, next: { $0.parent }).contains { controller in
			((controller as? UINavigationController)?.viewControllers.count ?? 0) > 1
		}
	}

	private static func screen(around view: UIView) -> UIViewController? {
		var responder = view.next
		while let current = responder {
			if let controller = current as? UIViewController { return controller }
			responder = current.next
		}
		return nil
	}
}
#endif
