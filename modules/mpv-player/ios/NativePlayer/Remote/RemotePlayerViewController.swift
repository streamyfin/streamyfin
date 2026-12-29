#if os(iOS)
import Combine
import SwiftUI
import UIKit

/// Hosts the remote player's screen, full screen or as the iPad's panel (PlayerScreenStand), and nothing that drives the phone: the status bar stays as
/// the app has it, the phone turns as the app allows and sleeps on its own delay (the idle timer is left
/// alone), no MPVolumeView (the volume keys keep the system's HUD and the phone's volume) and no pinch.
final class RemotePlayerViewController: UIViewController {
	private let viewModel: PlayerViewModel
	private let screen: RemoteScreenState
	/// Set as a drag begins: it started on a scrolled column, or it scrubs the bar. Either keeps the screen open.
	private var dragStartedScrolled = false
	private var dragScrubbed = false
	/// The same, over the list drawn in the iPad's panel.
	private var dragOverList = false
	private var unfollowPlace: AnyCancellable?

	init(viewModel: PlayerViewModel, screen: RemoteScreenState) {
		self.viewModel = viewModel
		self.screen = screen
		super.init(nibName: nil, bundle: nil)
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) {
		fatalError("init(coder:) is not supported")
	}

	// No supportedInterfaceOrientations override: UIKit's default, as for the app's own screens, so the
	// screen turns with the phone where the app does (and the app's window lock still applies).

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = .black

		let hosting = UIHostingController(
			rootView: RemotePlayerRootView(viewModel: viewModel, screen: screen)
		)
		hosting.view.backgroundColor = .clear
		addChild(hosting)
		hosting.view.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(hosting.view)
		NSLayoutConstraint.activate([
			hosting.view.topAnchor.constraint(equalTo: view.topAnchor),
			hosting.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
			hosting.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
			hosting.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
		])
		hosting.didMove(toParent: self)
		// The keyboard is the page's while the screen stands beside it: the panel keeps its height.
		// Its own while its list asks for a name.
		unfollowPlace = screen.$place.combineLatest(screen.$audioList)
			.map { place, list in place == .fullScreen || list.prompt != nil }
			.removeDuplicates()
			.sink { [weak hosting] followsKeyboard in
				hosting?.safeAreaRegions = followsKeyboard ? .all : .container
			}

		// Watches every drag alongside the screen's own gestures (the bar's scrub, the column's scroll, the buttons)
		// and takes none of them; RemoteGestures decides on release whether it closes like the chevron.
		let dragDown = UIPanGestureRecognizer(target: self, action: #selector(dragged(_:)))
		dragDown.cancelsTouchesInView = false
		dragDown.delegate = self
		view.addGestureRecognizer(dragDown)
	}

	/// VoiceOver's escape gesture closes the panel's list, else puts the panel away, as its chevron does.
	override func accessibilityPerformEscape() -> Bool {
		guard screen.place == .panel else { return super.accessibilityPerformEscape() }
		if screen.audioList.isShown {
			screen.askList { $0.close() }
		} else {
			viewModel.close()
		}
		return true
	}

	@objc private func dragged(_ pan: UIPanGestureRecognizer) {
		switch pan.state {
		case .began, .changed:
			if viewModel.isScrubbing { dragScrubbed = true }
		case .ended:
			guard !dragScrubbed, !dragStartedScrolled, !dragOverList else { return }
			let close = RemoteGestures.shouldDismissOnDrag(
				distance: Double(pan.translation(in: view).y),
				velocity: Double(pan.velocity(in: view).y),
				height: Double(view.bounds.height)
			)
			if close { viewModel.close() }
		default:
			break
		}
	}
}

extension RemotePlayerViewController: UIGestureRecognizerDelegate {
	func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
		dragScrubbed = viewModel.isScrubbing
		dragStartedScrolled = false
		dragOverList = !RemoteGestures.screenDragCloses(
			inPanel: screen.place == .panel, listShown: screen.audioList.isShown
		)
		// The column's scroll view, if the drag starts in it: scrolled down, the drag scrolls it back instead.
		var hit = view.hitTest(gestureRecognizer.location(in: view), with: nil)
		while let candidate = hit, candidate !== view {
			if let scroll = candidate as? UIScrollView {
				dragStartedScrolled = scroll.contentOffset.y > -scroll.adjustedContentInset.top + 1
				break
			}
			hit = candidate.superview
		}
		return true
	}

	func gestureRecognizer(
		_ gestureRecognizer: UIGestureRecognizer,
		shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
	) -> Bool {
		true
	}
}
#endif
