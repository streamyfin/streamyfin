import CoreGraphics
import Foundation

@main
enum OnScreenMatchTests {
	static func main() {
		testMatching()
		testTracker()
		testPortraits()
		testAlignment()
		print("OnScreenMatch tests passed")
	}

	/// Two directions a known angle apart: their similarity is `cosine`.
	private static func face(_ cosine: Float) -> FaceEmbedding {
		FaceEmbedding([cosine, (1 - cosine * cosine).squareRoot()])
	}

	private static func testMatching() {
		let ann = (id: "ann", face: face(1))
		precondition(matchFaces([face(0.9)], to: [ann]) == ["ann"])
		precondition(matchFaces([face(0.34)], to: [ann]).isEmpty, "a face not alike enough gets no name")
		precondition(matchFaces([], to: [ann]).isEmpty)
		precondition(matchFaces([face(0.9)], to: []).isEmpty)
		precondition(matchFaces([face(0.8), face(0.95)], to: [ann]) == ["ann"], "a person is in a picture once")

		// Both faces are most like Ann. The surest one is her, the other takes its next best.
		let bo = (id: "bo", face: FaceEmbedding([0.6, 0.8]))
		let found = matchFaces([FaceEmbedding([0.9, 0.436]), FaceEmbedding([1, 0])], to: [ann, bo])
		precondition(found == ["ann", "bo"], "unexpected \(found)")
	}

	private static func testTracker() {
		var tracker = OnScreenTracker()
		tracker.saw(["ann"], at: 100, now: 100)
		tracker.saw(["bo"], at: 102, now: 102)
		precondition(tracker.listed(at: 102) == ["ann", "bo"], "stays over a cut")
		tracker.saw(["bo", "ann"], at: 103, now: 103)
		precondition(tracker.listed(at: 103) == ["ann", "bo"], "keeps the places")
		precondition(tracker.listed(at: 107) == ["ann", "bo"])
		precondition(tracker.listed(at: 107.1).isEmpty, "gone after the hold")
		precondition(tracker.listed(at: 50).isEmpty, "gone after a seek back")
		tracker.saw(["cy"], at: 50, now: 50)
		tracker.saw(["cy", "di"], at: 48, now: 50)
		precondition(tracker.listed(at: 50) == ["cy", "di"], "who left just before is listed after")
		precondition(tracker.listed(at: 53) == ["cy"], "an older picture does not make a person older")
		tracker.clear()
		precondition(tracker.listed(at: 50).isEmpty)

		// A skip under hidden controls, then a pause: the paused picture first, then those kept from before the skip.
		tracker.saw(["ann"], at: 110, now: 110)
		for kept in [97.0, 98, 99, 109] { tracker.saw(kept == 97 ? ["bo"] : [], at: kept, now: 110) }
		precondition(tracker.listed(at: 110) == ["ann"], "a picture from before a skip neither removes nor adds anyone")
	}

	private static func testPortraits() {
		let cast = ["ann", "bo", "cy"]
		var portraits = CastPortraits()
		precondition(portraits.missing(of: cast) == cast)
		portraits.add(face(1), of: "ann")
		portraits.add(nil, of: "bo")
		precondition(portraits.faces.map(\.id) == ["ann"])
		precondition(portraits.missing(of: cast) == ["cy"], "only one that never came is asked for again")
		portraits.add(face(0.5), of: "cy")
		precondition(portraits.missing(of: cast).isEmpty)
	}

	private static func testAlignment() {
		guard #available(macOS 13.0, *) else { return }
		// A square turned a quarter, doubled and moved comes back onto itself.
		let square = [CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 0), CGPoint(x: 10, y: 10), CGPoint(x: 0, y: 10)]
		let moved = square.map { CGPoint(x: -2 * $0.y + 50, y: 2 * $0.x + 7) }
		guard let back = FaceFinder.alignment(of: moved, to: square) else { preconditionFailure("no alignment") }
		for (point, target) in zip(moved, square) {
			let landed = point.applying(back)
			precondition(hypot(landed.x - target.x, landed.y - target.y) < 0.001, "\(landed) is not \(target)")
		}
		precondition(FaceFinder.alignment(of: [.zero, .zero], to: [.zero, .zero]) == nil, "one point has no size")
	}
}
