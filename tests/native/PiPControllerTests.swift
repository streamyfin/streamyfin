import AVKit

/// Stands in for the module's logger, which needs the app.
final class Logger {
	static let shared = Logger()
	func log(_ message: String, type: String) {}
}

private final class Host: PiPControllerDelegate {
	func pipController(_ controller: PiPController, willStartPictureInPicture: Bool) {}
	func pipController(_ controller: PiPController, didStartPictureInPicture: Bool) {}
	func pipController(_ controller: PiPController, willStopPictureInPicture: Bool) {}
	func pipController(_ controller: PiPController, didStopPictureInPicture: Bool) {}
	func pipController(_ controller: PiPController, didChangeVisibility visible: Bool) {}
	func pipController(
		_ controller: PiPController,
		restoreUserInterfaceForPictureInPictureStop completionHandler: @escaping (Bool) -> Void
	) {}
	func pipControllerPlay(_ controller: PiPController) {}
	func pipControllerPause(_ controller: PiPController) {}
	func pipController(_ controller: PiPController, skipByInterval interval: CMTime) {}
	func pipControllerIsPlaying(_ controller: PiPController) -> Bool { true }
	func pipControllerDuration(_ controller: PiPController) -> Double { 600 }
	func pipControllerCurrentPosition(_ controller: PiPController) -> Double { 0 }
}

@main
enum PiPControllerTests {
	static func main() {
		precondition(AVPictureInPictureController.isPictureInPictureSupported(), "The check needs AVKit's controller")
		let layer = AVSampleBufferDisplayLayer()
		let host = Host()

		// AVKit ends a session as its controller goes, so one kept alive keeps its window on screen.
		weak var closed: PiPController?
		autoreleasepool {
			let controller = PiPController(sampleBufferDisplayLayer: layer, delegate: host)
			closed = controller
			controller.close()
		}
		RunLoop.main.run(until: Date().addingTimeInterval(0.2))
		precondition(closed == nil, "A closed controller must not stay alive")
		precondition(layer.controlTimebase == nil, "A closed controller takes its timebase off the layer")

		// A window still closing needs its controller until AVKit says it is gone, or that it never opened.
		let answers: [(PiPController, AVPictureInPictureController) -> Void] = [
			{ $0.pictureInPictureControllerDidStopPictureInPicture($1) },
			{ $0.pictureInPictureController($1, failedToStartPictureInPictureWithError: CancellationError()) },
		]
		for answer in answers {
			let closingLayer = AVSampleBufferDisplayLayer()
			let avKit = AVPictureInPictureController(playerLayer: AVPlayerLayer())!
			weak var closing: PiPController?
			var freed = false
			autoreleasepool {
				let controller = PiPController(sampleBufferDisplayLayer: closingLayer, delegate: host)
				closing = controller
				controller.onFreed = { freed = true }
				controller.pictureInPictureControllerWillStopPictureInPicture(avKit)
				controller.close()
			}
			RunLoop.main.run(until: Date().addingTimeInterval(0.2))
			precondition(closing != nil && !freed, "A closing window keeps its controller")
			autoreleasepool { closing.map { answer($0, avKit) } }
			RunLoop.main.run(until: Date().addingTimeInterval(0.2))
			precondition(closing == nil && freed, "A controller must not outlive its closed window")
		}

		// The engine loads its next film while the window closes, and the viewer asks for a window meanwhile.
		let requests: [(name: String, ask: (ClosingPictureInPicture) -> Void, starts: Bool)] = [
			("asked by the viewer", { _ = $0.allowsNextController(manualStart: true) }, true),
			("an automatic check after it", {
				_ = $0.allowsNextController(manualStart: true)
				_ = $0.allowsNextController(manualStart: false)
			}, true),
			("nobody asked", { _ = $0.allowsNextController(manualStart: false) }, false),
			("stopped, destroyed or loaded again since", {
				_ = $0.allowsNextController(manualStart: true)
				$0.forgetStart()
			}, false),
		]
		for request in requests {
			let closingLayer = AVSampleBufferDisplayLayer()
			let avKit = AVPictureInPictureController(playerLayer: AVPlayerLayer())!
			let closing = ClosingPictureInPicture()
			weak var controller: PiPController?
			var starts: [Bool] = []
			autoreleasepool {
				let made = PiPController(sampleBufferDisplayLayer: closingLayer, delegate: host)
				controller = made
				made.pictureInPictureControllerWillStopPictureInPicture(avKit)
				closing.close(made) { starts.append($0) }
			}
			precondition(!closing.allowsNextController(manualStart: false), "The next controller waits for the window")
			request.ask(closing)
			autoreleasepool { controller?.pictureInPictureControllerDidStopPictureInPicture(avKit) }
			RunLoop.main.run(until: Date().addingTimeInterval(0.2))
			precondition(starts == [request.starts], "\(request.name): expected \(request.starts), got \(starts)")
			precondition(!closing.isStartWaiting, "\(request.name): a start is made once")
			precondition(closing.allowsNextController(manualStart: true), "\(request.name): the next controller can be made")
			precondition(!closing.isStartWaiting, "\(request.name): nothing left to wait for")
		}

		// The JS player loads its next video on the same layer.
		let next = PiPController(sampleBufferDisplayLayer: layer, delegate: host)
		precondition(layer.controlTimebase != nil, "The next controller sets its own timebase")
		withExtendedLifetime(next) {}
		print("PiP controller: OK")
	}
}
