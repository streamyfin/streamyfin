import Foundation

/// The rules for playing on an external display (a monitor or TV on a USB-C or
/// HDMI cable, a dock, AR glasses, an AirPlay receiver used as a second screen):
/// the video goes to the display and the device keeps the controls, as the Apple
/// TV app does: no picture in picture while the display shows the video, and
/// playback pauses when the user leaves the app.
///
/// Both rules read only what is true now. Leaving the app takes the display's
/// scene away (on a device right after the app reaches the background, in the
/// simulator while it is still inactive); locking the device does not. So a
/// display that leaves while the app is not in front means nobody sees the
/// video any more.
///
/// Kept free of UIKit so `scripts/ios/test-external-display-policy.sh` can run
/// it on macOS. The reasons, with sources, are in
/// `.claude/learned-facts/external-display-needs-scene-accessory.md`.
enum ExternalDisplayPolicy {
	/// The scene roles iOS gives an external display. The interactive one is the
	/// name iOS 13 to 15 used, read by its raw value so no deprecated symbol is
	/// spelled out.
	static let sceneRoleRawValues: Set<String> = [
		"UIWindowSceneSessionRoleExternalDisplayNonInteractive",
		"UIWindowSceneSessionRoleExternalDisplay",
	]

	static func isExternalDisplayRole(_ rawValue: String) -> Bool {
		sceneRoleRawValues.contains(rawValue)
	}

	enum Placement: String {
		case device
		case display
	}

	/// Picture in picture comes first: its window is on the device. A display that
	/// connects while it is up ends it (`ExternalDisplayCoordinator.connect`).
	static func placement(displayConnected: Bool, pictureInPictureActive: Bool) -> Placement {
		displayConnected && !pictureInPictureActive ? .display : .device
	}

	/// The display left while it showed the video. With the app in front that is
	/// an unplug, and the video comes back to the device; with the app inactive or
	/// in the background, the user left (or unplugged a locked device), nobody
	/// sees the video, and playback pauses.
	static func pausesWhenDisplayLeaves(videoWasOnDisplay: Bool, deviceActive: Bool) -> Bool {
		videoWasOnDisplay && !deviceActive
	}

	enum ControlsChange: Equatable {
		case none
		case reveal
		case autoHide
	}

	/// What the controls do when the video changes place. On the display the
	/// device is the remote, so the controls come up and stay, unless they are
	/// locked: unlocking shows them. Back on the device, visible controls hide
	/// after the usual delay again.
	static func controlsChange(movingTo placement: Placement, controlsLocked: Bool, controlsVisible: Bool)
		-> ControlsChange
	{
		switch placement {
		case .display: controlsLocked ? .none : .reveal
		case .device: controlsVisible ? .autoHide : .none
		}
	}

	/// What a logged event is about.
	enum LogEvent {
		/// The player's own scene deactivates, activates, enters the background or
		/// comes back: four lines on every lock, unlock and app switch.
		case deviceScene
		/// The player, the display or picture in picture came or went, or playback
		/// paused: where the video is, or whether it plays.
		case placement
	}

	/// Every event goes to the system log; only what moves or pauses the video goes
	/// to the app's log too. That log keeps its last 250 lines (`MAX_LOG_ENTRIES`),
	/// and on a device the scene changes made 128 of 172 lines in fifteen minutes,
	/// pushing every other line out.
	static func reachesAppLog(_ event: LogEvent) -> Bool {
		event == .placement
	}
}
