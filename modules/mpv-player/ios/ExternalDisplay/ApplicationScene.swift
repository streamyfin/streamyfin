import ExpoModulesCore
import UIKit

/// The app's scene and window, for lookups that start from no view. Expo's `SceneGeometry`
/// picks from every connected scene there, the external display's included, and iOS may list
/// that one first; Expo comes precompiled, so a patch to its source never reaches the app.
enum ApplicationScene {
	static func current() -> UIWindowScene? {
		#if os(iOS) && !targetEnvironment(macCatalyst)
		let scenes = ExternalDisplayCoordinator.applicationWindowScenes()
		return scenes.first { $0.activationState == .foregroundActive }
			?? scenes.first { $0.activationState == .foregroundInactive }
			?? scenes.first
		#else
		return SceneGeometry.windowScene()
		#endif
	}

	static func keyWindow() -> UIWindow? {
		guard let scene = current() else { return nil }
		return scene.windows.first { $0.isKeyWindow } ?? scene.windows.first
	}
}
