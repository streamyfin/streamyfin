import UIKit

extension UIViewController {
	/// Whether a menu, a sheet, a popover or an alert is open over this screen. Nothing says when a SwiftUI `Menu`
	/// closes, so this is read when needed, never kept.
	var hasOpenOverlay: Bool {
		// A child answers for itself and for the screens around it: the player's layers are children.
		if presentedViewController != nil || children.contains(where: { $0.presentedViewController != nil }) {
			return true
		}
		return viewIfLoaded?.hasHeldButton == true
	}
}

private extension UIView {
	/// iOS draws a `Menu` as a UIButton, held while its menu is open. tvOS draws another control, whose open menu only
	/// shows as a presented controller.
	var hasHeldButton: Bool {
		(self as? UIButton)?.isHeld == true || subviews.contains { $0.hasHeldButton }
	}
}
