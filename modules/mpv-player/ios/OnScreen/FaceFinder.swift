import CoreGraphics
import CoreML
import Foundation
import Vision

/// A face as a direction in the model's space: two faces of one person point the same way.
struct FaceEmbedding {
	private let values: [Float]

	init(_ raw: [Float]) {
		let length = raw.reduce(0) { $0 + $1 * $1 }.squareRoot()
		values = length > 0 ? raw.map { $0 / length } : raw
	}

	/// -1 to 1, the cosine of the angle between the two.
	func similarity(to other: FaceEmbedding) -> Float {
		zip(values, other.values).reduce(0) { $0 + $1.0 * $1.1 }
	}
}

/// Finds the faces in a picture and turns each into an embedding, all on the device: Apple's Vision
/// finds them, SFace (OnScreen/Models, Apache 2.0) reads them. Not thread safe: one queue at a time.
@available(iOS 16.0, tvOS 16.0, macOS 13.0, *)
final class FaceFinder {
	/// Where SFace wants the eyes, the nose and the mouth's corners in its square, left to right.
	private static let template: [CGPoint] = [
		CGPoint(x: 38.2946, y: 51.6963), CGPoint(x: 73.5318, y: 51.5014),
		CGPoint(x: 56.0252, y: 71.7366),
		CGPoint(x: 41.5493, y: 92.3655), CGPoint(x: 70.7299, y: 92.2041),
	]
	private static let side = 112

	private let model: MLModel

	init(modelURL: URL) throws {
		model = try MLModel(contentsOf: modelURL)
	}

	/// The faces at least `minHeight` of the picture tall, the tallest first.
	func faces(in image: CGImage, minHeight: CGFloat) throws -> [FaceEmbedding] {
		let request = VNDetectFaceLandmarksRequest()
		try VNImageRequestHandler(cgImage: image).perform([request])
		return try (request.results ?? [])
			.filter { $0.boundingBox.height >= minHeight }
			.sorted { $0.boundingBox.height > $1.boundingBox.height }
			.compactMap { face in
				guard let points = Self.points(of: face, width: image.width, height: image.height) else { return nil }
				return try embedding(of: image, points: points)
			}
	}

	/// The five points of `template` on the face, in pixels from the top left.
	private static func points(of face: VNFaceObservation, width: Int, height: Int) -> [CGPoint]? {
		let size = CGSize(width: width, height: height)
		func points(_ region: VNFaceLandmarkRegion2D?) -> [CGPoint]? {
			guard let region, region.pointCount > 0 else { return nil }
			return region.pointsInImage(imageSize: size).map { CGPoint(x: $0.x, y: size.height - $0.y) }
		}
		func center(_ points: [CGPoint]) -> CGPoint {
			CGPoint(
				x: points.reduce(0) { $0 + $1.x } / CGFloat(points.count),
				y: points.reduce(0) { $0 + $1.y } / CGFloat(points.count))
		}
		guard let landmarks = face.landmarks,
			let oneEye = points(landmarks.leftEye), let otherEye = points(landmarks.rightEye),
			let nose = points(landmarks.noseCrest), let lips = points(landmarks.outerLips)
		else { return nil }
		let eyes = [center(oneEye), center(otherEye)].sorted { $0.x < $1.x }
		let between = center(eyes)
		func distance(_ point: CGPoint) -> CGFloat { hypot(point.x - between.x, point.y - between.y) }
		// The mouth's corners are its ends along the line of the eyes, whatever the head's tilt.
		func along(_ point: CGPoint) -> CGFloat {
			point.x * (eyes[1].x - eyes[0].x) + point.y * (eyes[1].y - eyes[0].y)
		}
		guard let tip = nose.max(by: { distance($0) < distance($1) }),
			let left = lips.min(by: { along($0) < along($1) }), let right = lips.max(by: { along($0) < along($1) })
		else { return nil }
		return [eyes[0], eyes[1], tip, left, right]
	}

	/// The turn, scale and shift that bring `points` closest to `template` (least squares).
	static func alignment(of points: [CGPoint], to template: [CGPoint]) -> CGAffineTransform? {
		let count = CGFloat(points.count)
		let from = CGPoint(x: points.reduce(0) { $0 + $1.x } / count, y: points.reduce(0) { $0 + $1.y } / count)
		let to = CGPoint(x: template.reduce(0) { $0 + $1.x } / count, y: template.reduce(0) { $0 + $1.y } / count)
		var a: CGFloat = 0, b: CGFloat = 0, spread: CGFloat = 0
		for (point, target) in zip(points, template) {
			let p = CGPoint(x: point.x - from.x, y: point.y - from.y)
			let t = CGPoint(x: target.x - to.x, y: target.y - to.y)
			a += p.x * t.x + p.y * t.y
			b += p.x * t.y - p.y * t.x
			spread += p.x * p.x + p.y * p.y
		}
		guard spread > 0 else { return nil }
		a /= spread
		b /= spread
		return CGAffineTransform(
			a: a, b: b, c: -b, d: a, tx: to.x - a * from.x + b * from.y, ty: to.y - b * from.x - a * from.y)
	}

	private func embedding(of image: CGImage, points: [CGPoint]) throws -> FaceEmbedding? {
		guard let transform = Self.alignment(of: points, to: Self.template) else { return nil }
		let side = Self.side
		var buffer: CVPixelBuffer?
		CVPixelBufferCreate(nil, side, side, kCVPixelFormatType_32BGRA, nil, &buffer)
		guard let buffer else { return nil }
		CVPixelBufferLockBaseAddress(buffer, [])
		guard
			let context = CGContext(
				data: CVPixelBufferGetBaseAddress(buffer), width: side, height: side, bitsPerComponent: 8,
				bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
				space: CGColorSpace(name: CGColorSpace.sRGB)!,
				bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
		else {
			CVPixelBufferUnlockBaseAddress(buffer, [])
			return nil
		}
		// Off the picture's edge, black: the memory is not cleared for us.
		context.setFillColor(gray: 0, alpha: 1)
		context.fill(CGRect(x: 0, y: 0, width: side, height: side))
		context.interpolationQuality = .medium
		// Core Graphics counts from the bottom, the points from the top.
		context.translateBy(x: 0, y: CGFloat(side))
		context.scaleBy(x: 1, y: -1)
		context.concatenate(transform)
		context.translateBy(x: 0, y: CGFloat(image.height))
		context.scaleBy(x: 1, y: -1)
		context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
		CVPixelBufferUnlockBaseAddress(buffer, [])

		let input = try MLDictionaryFeatureProvider(dictionary: ["face": MLFeatureValue(pixelBuffer: buffer)])
		guard let output = try model.prediction(from: input).featureValue(for: "embedding")?.multiArrayValue
		else { return nil }
		return FaceEmbedding(MLShapedArray<Float>(converting: output).scalars.map { $0 })
	}
}
