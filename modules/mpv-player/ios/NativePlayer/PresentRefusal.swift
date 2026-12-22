import Foundation

/// Why presentPlayer refuses a config before it builds a session, checked in this order.
enum PresentRefusal: Error, Equatable {
	case alreadyPresented
	case invalidStream
	case unsupportedEngine(String)
	/// presentRemotePlayer with no remote engine to drive.
	case noRemoteEngine
	/// presentRemotePlayer on a device that does not cast: tvOS and Catalyst.
	case remoteUnsupported
	/// presentAudioPlayer where the app keeps its own music screen: tvOS and Catalyst.
	case audioUnsupported

	/// The engine to build when the player can be presented, the refusal otherwise: the module
	/// reads the engine name here only.
	static func check(presented: Bool, streamIsValid: Bool, engine: String?) -> Result<NativeEngineKind, PresentRefusal> {
		if presented { return .failure(.alreadyPresented) }
		if !streamIsValid { return .failure(.invalidStream) }
		guard let kind = NativeEngineKind(configName: engine) else {
			return .failure(.unsupportedEngine(engine ?? ""))
		}
		return .success(kind)
	}

	/// Why presentRemotePlayer refuses, checked in this order: a player already up (local or remote), a
	/// device that does not cast, then no remote engine to drive; nil when it presents.
	init?(presented: Bool, hasRemoteEngine: Bool, isTv: Bool) {
		if presented {
			self = .alreadyPresented
		} else if isTv {
			self = .remoteUnsupported
		} else if !hasRemoteEngine {
			self = .noRemoteEngine
		} else {
			return nil
		}
	}

	/// Why presentAudioPlayer refuses, checked in this order: a player already up, whatever it plays, then a device
	/// without the audio screen; nil when it presents. It drives no engine, so it needs none.
	static func audio(presented: Bool, isTv: Bool) -> PresentRefusal? {
		if presented { return .alreadyPresented }
		return isTv ? .audioUnsupported : nil
	}
}
