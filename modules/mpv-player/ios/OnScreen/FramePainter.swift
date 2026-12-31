import CoreGraphics
import CoreVideo
import Foundation
import VideoToolbox

/// A frame of the film as a picture the faces can be looked for in. VideoToolbox converts, not Core Image,
/// which cannot read the three planes a software decoded frame comes in. HDR needs no
/// tone mapping: its faces are recognized as well as those of the same film in SDR.
@available(iOS 16.0, tvOS 16.0, macOS 13.0, *)
final class FramePainter {
	private var session: VTPixelTransferSession?

	deinit {
		if let session { VTPixelTransferSessionInvalidate(session) }
	}

	func image(of frame: CVPixelBuffer, maxWidth: CGFloat) -> CGImage? {
		if session == nil { VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &session) }
		let width = CGFloat(CVPixelBufferGetWidth(frame)), height = CGFloat(CVPixelBufferGetHeight(frame))
		guard let session, width > 0, height > 0 else { return nil }
		let scale = min(1, maxWidth / width)
		var picture: CVPixelBuffer?
		CVPixelBufferCreate(
			nil, Int(width * scale * Self.stretch(of: frame)), Int(height * scale), kCVPixelFormatType_32BGRA,
			[kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &picture)
		guard let picture, VTPixelTransferSessionTransferImage(session, from: frame, to: picture) == noErr else { return nil }
		var image: CGImage?
		VTCreateCGImageFromCVPixelBuffer(picture, options: nil, imageOut: &image)
		return image
	}

	/// DVDs and some broadcasts store narrow or wide pixels: a squeezed face is not recognized.
	private static func stretch(of frame: CVPixelBuffer) -> CGFloat {
		let ratio = CVBufferCopyAttachment(frame, kCVImageBufferPixelAspectRatioKey, nil) as? [CFString: Any]
		let across = (ratio?[kCVImageBufferPixelAspectRatioHorizontalSpacingKey] as? NSNumber)?.doubleValue ?? 1
		let down = (ratio?[kCVImageBufferPixelAspectRatioVerticalSpacingKey] as? NSNumber)?.doubleValue ?? 1
		return across > 0 && down > 0 ? CGFloat(across / down) : 1
	}
}
