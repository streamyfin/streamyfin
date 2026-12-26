#if os(iOS) && !targetEnvironment(macCatalyst)
import ObjectiveC
import UIKit

/// React Native builds an alert's window on the scene of `RCTKeyWindow()`, which stops at the
/// first foreground-active scene. The display's scene is active too, holds no key window, and
/// iOS often lists it first: the alert then got a window with no scene, shown on neither
/// screen. React Native comes precompiled, so instead of patching it, its alert window getter
/// is wrapped once the display's scene connects, and a window it leaves without a scene gets
/// the app's. Drop this once `RCTKeyWindow()` skips scenes that are not the app's.
enum AlertWindowScene {
	private static var installed = false

	/// Main thread only, as the scene callbacks that call it are.
	static func installOnce() {
		let selector = NSSelectorFromString("alertWindow")
		guard !installed,
			let alertClass = NSClassFromString("RCTAlertController"),
			let method = class_getInstanceMethod(alertClass, selector)
		else { return }
		installed = true
		typealias Getter = @convention(c) (AnyObject, Selector) -> UIWindow?
		let original = unsafeBitCast(method_getImplementation(method), to: Getter.self)
		let wrapped: @convention(block) (AnyObject) -> UIWindow? = { controller in
			let window = original(controller, selector)
			if let window, window.windowScene == nil, let scene = applicationScene() {
				window.windowScene = scene
				window.frame = scene.coordinateSpace.bounds
			}
			return window
		}
		method_setImplementation(method, imp_implementationWithBlock(wrapped))
	}

	private static func applicationScene() -> UIWindowScene? {
		let scenes = ExternalDisplayCoordinator.applicationWindowScenes()
		return scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
	}
}
#endif
