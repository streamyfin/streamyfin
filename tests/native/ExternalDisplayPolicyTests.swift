import Foundation

/// The external display rules of the native iOS player
/// (modules/mpv-player/ios/ExternalDisplay/ExternalDisplayPolicy.swift): the video
/// is on the display while the display's scene is there, and on the device
/// otherwise, picture in picture first; a display that leaves while the app is
/// not in front pauses playback.
@main
enum ExternalDisplayPolicyTests {
	typealias Policy = ExternalDisplayPolicy

	static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
		precondition(condition, message())
	}

	static func main() {
		roles()
		placement()
		pause()
		controls()
		logs()
		print("ExternalDisplayPolicyTests passed")
	}

	static func roles() {
		expect(
			Policy.isExternalDisplayRole("UIWindowSceneSessionRoleExternalDisplayNonInteractive"),
			"the non-interactive role is an external display")
		expect(
			Policy.isExternalDisplayRole("UIWindowSceneSessionRoleExternalDisplay"),
			"the role iOS 13 to 15 used is an external display")
		expect(
			!Policy.isExternalDisplayRole("UIWindowSceneSessionRoleApplication"),
			"the app's own scene is not")
	}

	static func placement() {
		expect(
			Policy.placement(displayConnected: false, pictureInPictureActive: true) == .device,
			"picture in picture with no display's scene keeps the video on the device")
		expect(
			Policy.placement(displayConnected: false, pictureInPictureActive: false) == .device,
			"with no display's scene the video is on the device: no display, an unplug, or the user away")
		expect(
			Policy.placement(displayConnected: true, pictureInPictureActive: false) == .display,
			"the display's scene takes the video")
		expect(
			Policy.placement(displayConnected: true, pictureInPictureActive: true) == .device,
			"picture in picture keeps the video on the device while a display is there")
	}

	static func pause() {
		expect(
			Policy.pausesWhenDisplayLeaves(videoWasOnDisplay: true, deviceActive: false),
			"leaving the app takes the display away: nobody sees the video, so it pauses (an unplug while locked too)")
		expect(
			!Policy.pausesWhenDisplayLeaves(videoWasOnDisplay: true, deviceActive: true),
			"an unplug in front of the user brings the video back to the device, playing")
		expect(
			!Policy.pausesWhenDisplayLeaves(videoWasOnDisplay: false, deviceActive: false),
			"a display that did not show the video (picture in picture was up) changes nothing")
	}

	static func controls() {
		expect(
			Policy.controlsChange(movingTo: .display, controlsLocked: false, controlsVisible: false) == .reveal,
			"the display takes the video: the device is the remote, so the controls come up")
		expect(
			Policy.controlsChange(movingTo: .display, controlsLocked: true, controlsVisible: false) == .none,
			"locked controls stay locked when a display connects")
		expect(
			Policy.controlsChange(movingTo: .device, controlsLocked: false, controlsVisible: true) == .autoHide,
			"back on the device, visible controls hide after the usual delay")
		expect(
			Policy.controlsChange(movingTo: .device, controlsLocked: true, controlsVisible: false) == .none,
			"back on the device, locked controls stay as they are")
	}

	static func logs() {
		expect(
			!Policy.reachesAppLog(.deviceScene),
			"the device's own scene changes (four lines on every lock, unlock and app switch) stay in the system log")
		expect(
			Policy.reachesAppLog(.placement),
			"what moves or pauses the video reaches the app's log as well")
	}
}
