#if os(iOS)
import ExpoModulesCore
import UIKit

/// Puts a player's screen in its place, full screen or as the panel of a couched iPad, moves it from one to the other
/// without closing it, and takes it away. The panel is a child of the window's root, so the page beside it answers: it
/// has no `presentingViewController`. The host keeps the screen and its model.
final class PlayerScreenStand {
	private(set) var place = PlayerScreenPlace.fullScreen
	private var container: PlayerPanelContainer?
	private var moving = false
	/// Asked during a move, done once it ends: a place, then the way out.
	private var wanted: PlayerScreenPlace?
	private var leave: (() -> Void)?

	func present(
		_ screen: UIViewController, place: PlayerScreenPlace, from context: UIViewController?, onPresented: @escaping () -> Void
	) throws {
		if place == .panel, attach(screen, completion: onPresented) { return }
		guard let presenter = resolvePlayerPresenter(from: context) else { throw NoPresenterException() }
		presentFullScreen(screen, from: presenter, completion: onPresented)
	}

	func move(_ screen: UIViewController, to next: PlayerScreenPlace) {
		guard !moving else {
			wanted = next
			return
		}
		guard next != place else { return }
		moving = true
		let moved = { [weak self] in self?.endMove(of: screen) ?? () }
		switch next {
		case .fullScreen:
			detach(screen)
			guard let presenter = resolvePlayerPresenter(from: nil) else {
				_ = attach(screen, completion: moved)
				return
			}
			presentFullScreen(screen, from: presenter, completion: moved)
		case .panel:
			let stand = { [weak self] in
				guard let self, self.leave == nil, self.attach(screen, completion: moved) else { return moved() }
			}
			guard let presenter = screen.presentingViewController else { return stand() }
			presenter.dismiss(animated: true, completion: stand)
		}
	}

	/// The screen slides down, then is gone.
	func remove(_ screen: UIViewController?, completion: @escaping () -> Void) {
		guard let screen else { return completion() }
		guard !moving else {
			leave = { [weak self] in
				guard let self else { return completion() }
				self.remove(screen, completion: completion)
			}
			return
		}
		if let container {
			// It takes no touch on its way out.
			container.isUserInteractionEnabled = false
			let view: UIView = screen.view
			UIView.animate(withDuration: Self.slide, delay: 0, options: [.beginFromCurrentState, .curveEaseIn], animations: {
				view.transform = CGAffineTransform(translationX: 0, y: container.bounds.height - view.center.y + view.bounds.height / 2)
			}, completion: { [weak self] _ in
				self?.detach(screen)
				completion()
			})
		} else if let presenter = screen.presentingViewController {
			presenter.dismiss(animated: true, completion: completion)
		} else {
			completion()
		}
	}

	func removeImmediately(_ screen: UIViewController?) {
		wanted = nil
		leave = nil
		guard let screen else { return }
		if container != nil {
			detach(screen)
		} else {
			screen.presentingViewController?.dismiss(animated: false)
		}
	}

	private static let slide: TimeInterval = PlayerConstants.panelSlideMs / 1000

	private func endMove(of screen: UIViewController) {
		moving = false
		let next = wanted
		wanted = nil
		if let leave {
			self.leave = nil
			leave()
		} else if let next {
			move(screen, to: next)
		}
	}

	private func presentFullScreen(_ screen: UIViewController, from presenter: UIViewController, completion: @escaping () -> Void) {
		place = .fullScreen
		screen.modalPresentationStyle = .fullScreen
		presenter.present(screen, animated: true, completion: completion)
	}

	/// Apple's steps for a container view controller; false without a window to stand in.
	private func attach(_ screen: UIViewController, completion: @escaping () -> Void) -> Bool {
		// The app's window, not the key one: an alert of React Native is a window of its own, key while it is up, and takes
		// the panel with it as it goes.
		let window = SceneGeometry.windowScene()?.windows.first { $0.windowLevel == .normal }
		guard let root = window?.rootViewController, let page = root.view else { return false }
		place = .panel
		let view: UIView = screen.view
		root.addChild(screen)
		let container = PlayerPanelContainer(panel: view)
		container.frame = page.bounds
		container.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		page.addSubview(container)
		self.container = container
		view.layer.cornerRadius = PlayerConstants.panelRadius
		view.layer.cornerCurve = .continuous
		view.clipsToBounds = true
		// The page beside it stays readable to VoiceOver.
		view.accessibilityViewIsModal = false
		container.layoutIfNeeded()
		screen.didMove(toParent: root)

		view.transform = CGAffineTransform(translationX: container.slideIn, y: 0)
		UIView.animate(withDuration: Self.slide, delay: 0, options: [.curveEaseOut, .allowUserInteraction], animations: {
			view.transform = .identity
		}, completion: { _ in completion() })
		return true
	}

	private func detach(_ screen: UIViewController) {
		guard let container else { return }
		self.container = nil
		let view: UIView = screen.view
		screen.willMove(toParent: nil)
		view.layer.removeAllAnimations()
		view.removeFromSuperview()
		container.removeFromSuperview()
		screen.removeFromParent()
		view.transform = .identity
		view.layer.cornerRadius = 0
		view.clipsToBounds = false
	}
}

/// As large as the window, to follow its size and its safe area: only the panel in it draws and takes touches.
private final class PlayerPanelContainer: UIView {
	private let panel: UIView
	private var place: PlayerPanelFrame {
		PlayerPanelFrame.of(
			width: bounds.width, height: bounds.height, safeTop: safeAreaInsets.top,
			rightToLeft: effectiveUserInterfaceLayoutDirection == .rightToLeft
		)
	}
	var slideIn: CGFloat { place.slideIn(windowWidth: bounds.width) }

	init(panel: UIView) {
		self.panel = panel
		super.init(frame: .zero)
		addSubview(panel)
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) {
		fatalError("init(coder:) is not supported")
	}

	override func layoutSubviews() {
		super.layoutSubviews()
		let place = place
		// Not `frame`, which a view that slides has none of.
		panel.bounds.size = CGSize(width: place.width, height: place.height)
		panel.center = CGPoint(x: place.x + place.width / 2, y: place.y + place.height / 2)
	}

	override func safeAreaInsetsDidChange() {
		super.safeAreaInsetsDidChange()
		setNeedsLayout()
	}

	override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
		panel.frame.contains(point)
	}
}
#endif
