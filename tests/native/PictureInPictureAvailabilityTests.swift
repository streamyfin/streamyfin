import Foundation

/// Whether picture in picture is possible for the native iOS player
/// (modules/mpv-player/ios/PictureInPictureAvailability.swift): the PiP
/// controller's content source is detached while an external display shows the
/// video and attached again once the video is back on the device, including for a
/// controller made while the display already had the video.
@main
enum PictureInPictureAvailabilityTests {
	final class Controller: PictureInPictureContentAttaching {
		var calls: [Bool] = []
		func setContentAttached(_ attached: Bool) { calls.append(attached) }
	}

	static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
		precondition(condition, message())
	}

	static func main() {
		changesReachTheController()
		aControllerMadeOnTheDisplayStartsDetached()
		aControllerMadeOnTheDeviceStartsAttached()
		print("PictureInPictureAvailabilityTests passed")
	}

	static func changesReachTheController() {
		let availability = PictureInPictureAvailability()
		let controller = Controller()
		availability.controllerCreated(controller)
		availability.set(false)
		expect(controller.calls.last == false, "the display takes the video: the content source is detached")
		availability.set(true)
		expect(controller.calls.last == true, "the video back on the device: the content source is attached again")
	}

	static func aControllerMadeOnTheDisplayStartsDetached() {
		let availability = PictureInPictureAvailability()
		availability.set(false)
		let controller = Controller()
		availability.controllerCreated(controller)
		expect(controller.calls == [false], "a controller made while the display shows the video is detached at once")
		availability.set(true)
		expect(controller.calls.last == true, "and attached once the video is back on the device")
	}

	static func aControllerMadeOnTheDeviceStartsAttached() {
		let availability = PictureInPictureAvailability()
		let controller = Controller()
		availability.controllerCreated(controller)
		expect(controller.calls == [true], "a controller made with the video on the device keeps its content source")
	}
}
