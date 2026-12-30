#if os(iOS) && !targetEnvironment(macCatalyst)
import UIKit
import os

/// The presented native player, which shows the video where the coordinator says.
protocol ExternalDisplayClient: AnyObject {
	/// The scene the player is in, once its view is in a window.
	var deviceScene: UIWindowScene? { get }
	/// Whether the picture in picture window is open: the player's screen comes
	/// back before the window closes.
	var isPictureInPictureActive: Bool { get }
	/// The display layer's status and control timebase, for the log.
	var videoState: String { get }
	/// Puts the video where the policy says, with picture in picture and the
	/// controls to match. Also called again with the same answer when the
	/// display's window lays out.
	func applyExternalDisplay(_ placement: ExternalDisplayPolicy.Placement)
	/// Ends picture in picture; the player reports it stopped as usual.
	func stopPictureInPicture()
	/// Pauses because the display left while the user was away.
	func pauseForLostDisplay()
}

/// Owns the window on an external display and decides, with
/// `ExternalDisplayPolicy`, where the player's video goes and when a lost display
/// pauses it. The player reports picture in picture, which only it knows, and
/// moves the video.
///
/// How the scene reaches the app depends on the SDK the app was built with, so both
/// paths end here:
/// - Built with the iOS 27 SDK and running on iOS 27, the scene connects only for the
///   scene accessory the player registers, and only while the player is presented
///   (`NativePlayerViewController.registerExternalDisplayAccessory`). Outside the
///   player the system mirrors the device. Leaving the app disconnects it too, and
///   coming back connects it again: meanwhile the video is on the device, paused.
/// - On iOS 26 and earlier the scene comes from the Info.plist role that
///   `plugins/withExternalDisplayScene.ts` writes, and stays connected as long as the
///   display is plugged in. A scene with no window leaves the display mirrored, so the
///   window exists only while a player is attached.
///
/// Main thread only, as UIKit's scene callbacks are.
final class ExternalDisplayCoordinator {
	static let shared = ExternalDisplayCoordinator()

	private weak var scene: UIWindowScene?
	private var window: UIWindow?
	private weak var client: ExternalDisplayClient?

	private var pictureInPictureActive = false
	/// Whether the player's scene is in front, as its scene announces it: the
	/// display's scene can go before the device's own state reads inactive.
	private var deviceActive = true
	private var placement = ExternalDisplayPolicy.Placement.device
	/// What the attached player was last given; nil until it has been given one.
	private var appliedPlacement: ExternalDisplayPolicy.Placement?

	/// Every line carries a sequence number and the uptime, and goes to the
	/// system log: the app's own log is written late in the background and keeps
	/// whole seconds only, and the order of these events is the evidence. The
	/// app's log gets the lines that move or pause the video
	/// (`ExternalDisplayPolicy.reachesAppLog`); the gaps in its numbers are the
	/// player's scene changes, in the system log only.
	private var sequence = 0
	private static let systemLog = os.Logger(
		subsystem: Bundle.main.bundleIdentifier ?? "streamyfin", category: "ExternalDisplay")

	private init() {
		let center = NotificationCenter.default
		let deviceSceneEvents: [(Notification.Name, String)] = [
			(UIScene.willDeactivateNotification, "device will deactivate"),
			(UIScene.didActivateNotification, "device did activate"),
			(UIScene.didEnterBackgroundNotification, "device did enter background"),
			(UIScene.willEnterForegroundNotification, "device will enter foreground"),
		]
		for (name, description) in deviceSceneEvents {
			center.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
				guard let self, let client = self.client,
					let scene = notification.object as? UIWindowScene,
					client.deviceScene === scene
				else { return }
				self.deviceActive = name == UIScene.didActivateNotification
				self.log(description, about: .deviceScene)
			}
		}
	}

	/// Where the video goes: the root view of the display's window. Nil when there is no
	/// display, or no player to show on it.
	var videoHost: UIView? { window?.rootViewController?.view }

	static func isExternalDisplay(_ scene: UIScene) -> Bool {
		ExternalDisplayPolicy.isExternalDisplayRole(scene.session.role.rawValue)
	}

	/// The app's own window scenes, the display's left out. Lookups that start from no
	/// view would otherwise land on the display's scene while it is connected.
	static func applicationWindowScenes() -> [UIWindowScene] {
		UIApplication.shared.connectedScenes
			.compactMap { $0 as? UIWindowScene }
			.filter { !isExternalDisplay($0) }
	}

	// MARK: - The player

	/// Each time the player's screen comes up, back from picture in picture too.
	func attach(_ client: ExternalDisplayClient) {
		guard self.client !== client else { return }
		self.client = client
		appliedPlacement = nil
		if scene == nil {
			scene = UIApplication.shared.connectedScenes
				.first { Self.isExternalDisplay($0) } as? UIWindowScene
		}
		pictureInPictureActive = client.isPictureInPictureActive
		deviceActive = UIApplication.shared.applicationState == .active
		updateWindow()
		update("player attached")
	}

	/// The player takes its video back before it lets go, so no frame is left on the
	/// display.
	func detach(_ client: ExternalDisplayClient) {
		guard self.client === client else { return }
		placement = .device
		log("player detached")
		client.applyExternalDisplay(placement)
		appliedPlacement = nil
		self.client = nil
		updateWindow()
	}

	/// From the attached player only: a player on its way out can still report.
	func pictureInPictureDidChange(_ active: Bool, in client: ExternalDisplayClient) {
		guard self.client === client, pictureInPictureActive != active else { return }
		pictureInPictureActive = active
		update("picture in picture \(active ? "started" : "stopped")")
	}

	// MARK: - The scenes

	fileprivate func connect(_ scene: UIWindowScene) {
		self.scene = scene
		updateWindow()
		update("display connected (\(Self.describe(scene)))")
		// Back in the app, or plugged in, with picture in picture up: the display
		// takes the video. Placement follows once the player reports it stopped.
		if let client, videoHost != nil, pictureInPictureActive {
			log("stopping picture in picture for the display")
			client.stopPictureInPicture()
		}
	}

	fileprivate func disconnect(_ scene: UIScene) {
		guard scene === self.scene else { return }
		self.scene = nil
		updateWindow()
		let pauses = client != nil && ExternalDisplayPolicy.pausesWhenDisplayLeaves(
			videoWasOnDisplay: placement == .display,
			deviceActive: deviceActive
		)
		// Before the video comes back to the device: automatic picture in picture
		// is allowed there again, and a paused video does not start it.
		if pauses { client?.pauseForLostDisplay() }
		update(pauses ? "display disconnected, paused" : "display disconnected")
	}

	fileprivate func hostDidLayout() {
		guard let client else {
			// The player went without detaching: the display goes back to
			// mirroring.
			updateWindow()
			return
		}
		appliedPlacement = placement
		client.applyExternalDisplay(placement)
	}

	// MARK: - State

	private func update(_ description: String) {
		guard let client else {
			log(description)
			return
		}
		placement = ExternalDisplayPolicy.placement(
			displayConnected: videoHost != nil,
			pictureInPictureActive: pictureInPictureActive
		)
		// The same placement again (picture in picture stopping with the video
		// on the device already) would only lay the video out once more.
		if placement == appliedPlacement {
			log("\(description): placement unchanged")
			return
		}
		log(description)
		appliedPlacement = placement
		client.applyExternalDisplay(placement)
	}

	private func updateWindow() {
		let target = client == nil ? nil : scene
		if let window, target == nil || window.windowScene !== target {
			window.isHidden = true
			self.window = nil
		}
		if window == nil, let target {
			let host = ExternalDisplayHostViewController()
			host.onLayout = { [weak self] in self?.hostDidLayout() }
			let window = UIWindow(windowScene: target)
			window.backgroundColor = .black
			window.rootViewController = host
			window.isHidden = false
			self.window = window
		}
	}

	// MARK: - Log

	private func log(_ event: String, about kind: ExternalDisplayPolicy.LogEvent = .placement) {
		sequence += 1
		let uptime = String(format: "%.3f", ProcessInfo.processInfo.systemUptime)
		let scene = client?.deviceScene.map { Self.describe($0.activationState) } ?? "none"
		let sessions = UIApplication.shared.openSessions
			.map { Self.describe($0.role) }
			.sorted()
			.joined(separator: ",")
		let state = client.map {
			"active=\(deviceActive) pip=\(pictureInPictureActive) video=\(placement.rawValue) \($0.videoState)"
		} ?? "no player"
		let line = "External display #\(sequence) @\(uptime)s: \(event)"
			+ " | scene=\(scene) screens=\(Self.screenCount) sessions=[\(sessions)] | \(state)"
		if ExternalDisplayPolicy.reachesAppLog(kind) {
			Logger.shared.log(line, type: "Info")
		}
		Self.systemLog.notice("\(line, privacy: .public)")
	}

	/// The displays the device drives, the scene system aside: whether a display
	/// is still plugged in while its scene is gone. Deprecated since iOS 16, read
	/// for the log only.
	private static var screenCount: Int { UIScreen.screens.count }

	private static func describe(_ scene: UIWindowScene) -> String {
		let size = scene.coordinateSpace.bounds.size
		return "\(Int(size.width))x\(Int(size.height)) pt at \(scene.traitCollection.displayScale)x"
	}

	private static func describe(_ state: UIScene.ActivationState) -> String {
		switch state {
		case .unattached: return "unattached"
		case .foregroundActive: return "foregroundActive"
		case .foregroundInactive: return "foregroundInactive"
		case .background: return "background"
		@unknown default: return "unknown"
		}
	}

	private static func describe(_ role: UISceneSession.Role) -> String {
		switch role.rawValue {
		case "UIWindowSceneSessionRoleApplication": return "app"
		case let raw where ExternalDisplayPolicy.isExternalDisplayRole(raw): return "display"
		case let raw: return raw
		}
	}
}

/// A black root view for the display's window; the player puts its video container in
/// it. Its layout reaches the player, so the video follows a display that changes mode.
private final class ExternalDisplayHostViewController: UIViewController {
	var onLayout: (() -> Void)?

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = .black
	}

	override func viewDidLayoutSubviews() {
		super.viewDidLayoutSubviews()
		onLayout?()
	}
}

/// The delegate of the external display's scene, for both paths above. Its Objective-C
/// name is the one the Info.plist role names; it sits in this file so the linker keeps
/// it along with the coordinator.
@objc(StreamyfinExternalDisplaySceneDelegate)
final class ExternalDisplaySceneDelegate: UIResponder, UIWindowSceneDelegate {
	/// What `plugins/withExternalDisplayScene.ts` writes into the Info.plist role.
	static let objcName = "StreamyfinExternalDisplaySceneDelegate"
	static let configurationName = "External Display"

	func scene(
		_ scene: UIScene,
		willConnectTo session: UISceneSession,
		options connectionOptions: UIScene.ConnectionOptions
	) {
		guard let windowScene = scene as? UIWindowScene,
			ExternalDisplayCoordinator.isExternalDisplay(windowScene)
		else { return }
		AlertWindowScene.installOnce()
		ExternalDisplayCoordinator.shared.connect(windowScene)
	}

	func sceneDidDisconnect(_ scene: UIScene) {
		ExternalDisplayCoordinator.shared.disconnect(scene)
	}
}
#endif
