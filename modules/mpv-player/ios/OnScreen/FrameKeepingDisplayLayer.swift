import AVFoundation

/// The layer mpv draws into, keeping hold of the last picture it was given so the app can look at it
/// without asking mpv, whose screenshots stall playback. At most one picture more in memory: on Apple TV mpv
/// keeps the same one for its own redraws, on iPhone and iPad it is the one with the subtitles drawn in.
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
