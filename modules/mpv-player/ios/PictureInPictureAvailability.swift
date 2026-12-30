import Foundation

/// A picture in picture controller that can make picture in picture impossible
/// by detaching its content source (PiPController.setContentAttached).
protocol PictureInPictureContentAttaching: AnyObject {
	func setContentAttached(_ attached: Bool)
}

/// Whether picture in picture is possible for the player: not while an external
/// display shows the video. A change reaches the controller at once, and a
/// controller made later, after the first frame and possibly with the video
/// already on the display, starts from the current answer. Foundation only, so
/// the standalone checks run it (tests/native/PictureInPictureAvailabilityTests.swift).
final class PictureInPictureAvailability {
	private(set) var isAvailable = true
	private weak var controller: PictureInPictureContentAttaching?

	func set(_ available: Bool) {
		isAvailable = available
		controller?.setContentAttached(available)
	}

	func controllerCreated(_ controller: PictureInPictureContentAttaching) {
		self.controller = controller
		controller.setContentAttached(isAvailable)
	}
}
