import Foundation

/// The numbers of who is on screen. Measured on 1,000 frames of ten films and episodes: about two thirds
/// of the faces get a name and about 1 % of the names are wrong.
enum OnScreenConstants {
	/// Two faces at least this alike are one person. 0.30 names 6 points more faces, with three times the wrong names.
	static let sameFace: Float = 0.35
	/// Smaller faces, as a share of the picture's height, are left alone.
	static let minFaceHeight: CGFloat = 0.05
	/// A person stays listed this long, in the film's seconds, after they were last seen: over a cut to
	/// whoever they talk to and a turn of the head.
	static let hold: Double = 4
	/// How often a new picture is looked at while the controls are up.
	static let interval: TimeInterval = 1
	/// The picture is scaled down to this width at most before the faces are looked for.
	static let maxWidth: CGFloat = 1920
	/// People shown at once, at most.
	static let maxShown = 5
}

/// Which cast member each face is. A person is in a picture once, so the surest pair goes first and
/// takes both its face and its person out.
func matchFaces(_ faces: [FaceEmbedding], to people: [(id: String, face: FaceEmbedding)]) -> [String] {
	let pairs = faces.enumerated().flatMap { index, face in
		people.map { (index: index, id: $0.id, score: face.similarity(to: $0.face)) }
	}
	.filter { $0.score >= OnScreenConstants.sameFace }
	.sorted { $0.score > $1.score }
	var usedFaces = Set<Int>()
	var found: [String] = []
	for pair in pairs where !usedFaces.contains(pair.index) && !found.contains(pair.id) {
		usedFaces.insert(pair.index)
		found.append(pair.id)
	}
	return found
}

/// The cast's faces, as their portraits come in, and whose is still to be asked for.
struct CastPortraits {
	private(set) var faces: [(id: String, face: FaceEmbedding)] = []
	/// Their portrait came and shows no face, which asking again would not change.
	private var faceless = Set<String>()

	mutating func add(_ face: FaceEmbedding?, of id: String) {
		if let face { faces.append((id, face)) } else { faceless.insert(id) }
	}

	/// Not asked for yet, or the server did not answer.
	func missing(of ids: [String]) -> [String] {
		ids.filter { id in !faceless.contains(id) && !faces.contains { $0.id == id } }
	}
}

/// Who was seen when, by the film's clock, so the list neither flickers at every cut nor survives a seek.
struct OnScreenTracker {
	private var seen: [(id: String, at: Double)] = []

	/// Those in a picture at `position`, with the film at `now`. A person already listed keeps their place. A
	/// picture kept from before a skip says nothing about now, and must not push out who is in the current one.
	mutating func saw(_ ids: [String], at position: Double, now: Double) {
		seen.removeAll { abs(now - $0.at) > OnScreenConstants.hold }
		guard abs(now - position) <= OnScreenConstants.hold else { return }
		for id in ids {
			if let index = seen.firstIndex(where: { $0.id == id }) {
				// A picture from just before may be looked at after a newer one.
				seen[index].at = max(seen[index].at, position)
			} else {
				seen.append((id, position))
			}
		}
	}

	func listed(at position: Double) -> [String] {
		seen.filter { abs(position - $0.at) <= OnScreenConstants.hold }.map(\.id)
	}

	mutating func clear() { seen = [] }
}
