import AVFoundation

/// Which player last took something the whole app shares: the audio session, the lock screen.
/// A player's stop can come after the next one started (the audio engine's waits behind a TLS
/// handshake), and it then undoes nothing: the other player's sound and lock screen are not its own.
struct SharedMediaHolder {
	private var purpose: PlayerAudioSession.Purpose?

	/// True when it was the other player's until now.
	@discardableResult
	mutating func take(for new: PlayerAudioSession.Purpose) -> Bool {
		defer { purpose = new }
		return !belongs(to: new)
	}

	/// False, and nothing changes, once the other player took it.
	mutating func release(for old: PlayerAudioSession.Purpose) -> Bool {
		guard belongs(to: old) else { return false }
		purpose = nil
		return true
	}

	/// Music and books are one player, video the other. Nobody's is anyone's.
	func belongs(to asking: PlayerAudioSession.Purpose) -> Bool {
		guard let purpose else { return true }
		return (purpose == .video) == (asking == .video)
	}
}

/// The one place the player changes the shared `AVAudioSession`, on a serial
/// queue of its own.
///
/// Every `AVAudioSession` call is a synchronous XPC round trip to the audio
/// server, which answers in milliseconds until it does not: on the main
/// thread `setCategory` and `setActive` blocked the app for 2 to 8 seconds
/// (Sentry REACT-NATIVE-G7, E0, DZ, J4, HC). So nothing here runs on main.
///
/// Only the thread moved. The session is still applied on every play(), as it
/// was when the call was inline: other audio code in the process shares the
/// session and can deactivate it with no notification (expo-audio does, 100 ms
/// after its last player pauses), and pausing and resuming is what brings the
/// audio back. Remembering that it "is" active would take that away.
///
/// A singleton because the session is one. Two engines can be alive at once
/// (a host's deinit is deferred), and their requests have to run in the order
/// they were made: a teardown after the activation queued before it, never
/// the other way round.
final class PlayerAudioSession {
	static let shared = PlayerAudioSession()

	private let queue = DispatchQueue(label: "streamyfin.player.audio-session", qos: .userInitiated)
	// Getters wait on the audio server too: on a queue of their own, a slow read
	// never delays the changes playback waits for.
	private let reads = DispatchQueue(label: "streamyfin.player.audio-session.reads", qos: .userInitiated)

	/// What plays, which sets the session's mode (`mode(for:)`).
	enum Purpose { case video, music, spokenAudio }

	/// Read and written on `queue` only. It decides who may tear down, never whether to activate.
	private var holder = SharedMediaHolder()

	private init() {}

	/// Applies the playback category for `purpose` and activates the session.
	/// `completion` runs on the main thread afterwards, whether or not the
	/// session took it.
	func activate(for purpose: Purpose = .video, completion: (() -> Void)? = nil) {
		queue.async {
			self.holder.take(for: purpose)
			// AVAudioSession is iOS and tvOS only; the standalone checks build this file on macOS for its queues.
			#if !os(macOS)
			let session = AVAudioSession.sharedInstance()
			do {
				try session.setCategory(.playback, mode: Self.mode(for: purpose), policy: .longFormAudio, options: [])
				try session.setActive(true)
			} catch {
				print("Failed to configure audio session: \(error)")
			}
			#endif
			if let completion {
				DispatchQueue.main.async(execute: completion)
			}
		}
	}

	/// Deactivate the session AND reset the category — `setActive(false)` alone
	/// leaves `.playback`/`.longFormAudio` on the shared singleton, so any later
	/// reactivation (foreground, route change, other modules) re-steals audio.
	///
	/// `completion` says, on the main thread, whether the session was given up.
	func tearDown(for purpose: Purpose = .video, completion: ((Bool) -> Void)? = nil) {
		queue.async {
			let givesUp = self.holder.release(for: purpose)
			#if !os(macOS)
			if givesUp {
				let session = AVAudioSession.sharedInstance()
				try? session.setActive(false, options: .notifyOthersOnDeactivation)
				try? session.setCategory(.ambient, mode: .default, options: [.mixWithOthers])
			}
			#endif
			if let completion {
				DispatchQueue.main.async { completion(givesUp) }
			}
		}
	}

	#if !os(macOS)
	private static func mode(for purpose: Purpose) -> AVAudioSession.Mode {
		switch purpose {
		case .video:
			// The movie mode turns on signal processing that all but cancels the
			// volume on wired headphones: the system volume moves and the sound
			// hardly does (EarPods, iOS 27.2.1). tvOS was not tested and keeps it.
			#if os(tvOS)
			return .moviePlayback
			#else
			return .default
			#endif
		case .music: return .default
		case .spokenAudio: return .spokenAudio
		}
	}

	/// For a player that leaves the session to mpv (no background playback):
	/// mpv keeps its hands off a playback session in another mode, which it takes
	/// for the host's, and would neither set moviePlayback nor deactivate it at
	/// the end. The theme music leaves one like that (expo-audio sets no mode).
	func leaveToMpv() {
		queue.async {
			let session = AVAudioSession.sharedInstance()
			guard session.category == .playback else { return }
			try? session.setCategory(.playback, mode: .moviePlayback, options: [.mixWithOthers])
		}
	}

	/// The name of the AirPlay output in the current route, nil without one:
	/// `currentRoute` is a call to the audio server like the setters. `completion`
	/// runs on the main thread.
	func airPlayOutputName(completion: @escaping (String?) -> Void) {
		read({
			AVAudioSession.sharedInstance().currentRoute.outputs.first { $0.portType == .airPlay }?.portName
		}, completion: completion)
	}
	#endif

	/// Runs a getter of the session off the main thread, and hands its answer to
	/// `completion` on the main thread.
	func read<Value>(_ value: @escaping () -> Value, completion: @escaping (Value) -> Void) {
		reads.async {
			let answer = value()
			DispatchQueue.main.async { completion(answer) }
		}
	}

	/// Returns once every change requested so far has been made. For the mpv
	/// work queue, ahead of the commands that open or restart the audio
	/// output. Never for the main thread, which is exactly what this type
	/// keeps out of the audio server.
	func waitForPendingChanges() {
		queue.sync {}
	}
}
