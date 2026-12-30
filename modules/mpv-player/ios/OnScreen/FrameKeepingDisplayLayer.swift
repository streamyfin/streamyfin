import AVFoundation

/// The layer mpv draws into, keeping hold of the last picture it was given so the app can look at it
/// without asking mpv, whose screenshots stall playback. mpv keeps the same picture for its own redraws,
/// so holding it costs no memory.
final class FrameKeepingDisplayLayer: AVSampleBufferDisplayLayer {
	private let lock = NSLock()
	private var picture: CVPixelBuffer?

	var latestFrame: CVPixelBuffer? {
		lock.lock()
		defer { lock.unlock() }
		return picture
	}

	/// On mpv's video thread.
	override func enqueue(_ sampleBuffer: CMSampleBuffer) {
		if let picture = CMSampleBufferGetImageBuffer(sampleBuffer) { keep(picture) }
		super.enqueue(sampleBuffer)
	}

	func dropFrame() { keep(nil) }

	private func keep(_ picture: CVPixelBuffer?) {
		lock.lock()
		self.picture = picture
		lock.unlock()
	}
}
