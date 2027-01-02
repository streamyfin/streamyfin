import CoreGraphics
import Foundation

/// Replays the cases it shares with the Android player (tests/native/Fixtures/on-screen-match.json).
@main
enum OnScreenMatchTests {
	private struct Cases: Decodable {
		struct Constants: Decodable {
			let sameFace: Float
			let minFaceHeight: CGFloat
			let hold: Double
			let interval: TimeInterval
			let maxShown: Int
		}
		struct Matching: Decodable {
			let name: String
			let faces: [[Float]]
			let people: [String: [Float]]
			let found: [String]
		}
		struct Tracker: Decodable {
			struct Step: Decodable {
				let saw: [String]?
				let at: Double?
				let now: Double
				let listed: [String]?
			}
			let name: String
			let steps: [Step]
		}
		struct Alignment: Decodable {
			let name: String
			let points: [[CGFloat]]
			let template: [[CGFloat]]
			let lands: Bool
		}
		let constants: Constants
		let matching: [Matching]
		let tracker: [Tracker]
		let alignment: [Alignment]
	}

	static func main() throws {
		let file = URL(fileURLWithPath: CommandLine.arguments[1])
		let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: file))
		precondition(!cases.matching.isEmpty && !cases.tracker.isEmpty && !cases.alignment.isEmpty)
		testConstants(cases.constants)
		cases.matching.forEach(testMatching)
		cases.tracker.forEach(testTracker)
		testPortraits()
		cases.alignment.forEach(testAlignment)
		print("OnScreenMatch tests passed")
	}

	private static func testConstants(_ shared: Cases.Constants) {
		precondition(OnScreenConstants.sameFace == shared.sameFace)
		precondition(OnScreenConstants.minFaceHeight == shared.minFaceHeight)
		precondition(OnScreenConstants.hold == shared.hold)
		precondition(OnScreenConstants.interval == shared.interval)
		precondition(OnScreenConstants.maxShown == shared.maxShown)
	}

	private static func testMatching(_ test: Cases.Matching) {
		let people = test.people.sorted { $0.key < $1.key }.map { (id: $0.key, face: FaceEmbedding($0.value)) }
		let found = matchFaces(test.faces.map(FaceEmbedding.init), to: people)
		precondition(found == test.found, "\(test.name): \(found)")
	}

	private static func testTracker(_ test: Cases.Tracker) {
		var tracker = OnScreenTracker()
		for step in test.steps {
			if let saw = step.saw, let at = step.at { tracker.saw(saw, at: at, now: step.now) }
			guard let listed = step.listed else { continue }
			precondition(tracker.listed(at: step.now) == listed, "\(test.name), at \(step.now): \(tracker.listed(at: step.now))")
		}
		tracker.clear()
		precondition(tracker.listed(at: test.steps.last?.now ?? 0).isEmpty, "\(test.name): cleared")
	}

	private static func testPortraits() {
		let cast = ["ann", "bo", "cy"]
		var portraits = CastPortraits()
		precondition(portraits.missing(of: cast) == cast)
		portraits.add(FaceEmbedding([1, 0]), of: "ann")
		portraits.add(nil, of: "bo")
		precondition(portraits.faces.map(\.id) == ["ann"])
		precondition(portraits.missing(of: cast) == ["cy"], "only one that never came is asked for again")
		portraits.add(FaceEmbedding([0, 1]), of: "cy")
		precondition(portraits.missing(of: cast).isEmpty)
	}

	private static func testAlignment(_ test: Cases.Alignment) {
		guard #available(macOS 13.0, *) else { return }
		let points = test.points.map { CGPoint(x: $0[0], y: $0[1]) }
		let template = test.template.map { CGPoint(x: $0[0], y: $0[1]) }
		let back = FaceFinder.alignment(of: points, to: template)
		precondition((back != nil) == test.lands, test.name)
		guard let back else { return }
		for (point, target) in zip(points, template) {
			let landed = point.applying(back)
			precondition(hypot(landed.x - target.x, landed.y - target.y) < 0.001, "\(test.name): \(landed) is not \(target)")
		}
	}
}
