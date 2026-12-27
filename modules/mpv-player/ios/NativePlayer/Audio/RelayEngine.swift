import Foundation

/// A press on the audio screen, for JS to give the audio session.
enum RelayAction: Equatable {
	case play, pause, next, previous
	case seek(positionSec: Double)
	case rate(Double)

	/// The JS AudioPlayerAction (AudioPlayerPresentation.types.ts).
	var body: [String: Any] {
		switch self {
		case .play: return ["type": "play"]
		case .pause: return ["type": "pause"]
		case .next: return ["type": "next"]
		case .previous: return ["type": "previous"]
		case .seek(let positionSec): return ["type": "seek", "positionSec": positionSec]
		case .rate(let rate): return ["type": "rate", "rate": rate]
		}
	}
}

/// The engine of the audio screen, which plays nothing: the app's audio session plays, on the phone or on a TV.
/// It answers the chrome with what JS last published of the session, and turns each press into one action; what a
/// press changes shows once the session publishes it. It has no rendering face, so the chrome reads it as remote.
/// Main thread only; after `shutdown()` it says and sends nothing. Android: RelayEngine.kt.
final class RelayEngine: TransportEngine, QueueEngine {
	weak var delegate: PlayerEngineDelegate?

	private let now: () -> Double
	private let send: (RelayAction) -> Void

	/// Where a seek was asked to go, kept until the session answers it: a position from before it would bring the
	/// bar back.
	private struct Hold {
		let target: Double
		let since: Double
	}

	private var playing = false
	private var loading = false
	private var position = 0.0
	private var duration = 0.0
	private var rate = 1.0
	private(set) var currentItemId: String?
	private var hold: Hold?
	private var published = false
	private var saidReady = false
	private var stopped = false

	/// `now` in milliseconds; `send` gets one action per press.
	init(now: @escaping () -> Double, send: @escaping (RelayAction) -> Void) {
		self.now = now
		self.send = send
	}

	// MARK: - What JS publishes

	func publish(playing: Bool, loading: Bool, positionSec: Double, durationSec: Double, rate: Double, itemId: String?) {
		guard !stopped else { return }
		let pauseChanged = !published || playing != self.playing
		let loadingChanged = !published || loading != self.loading
		published = true
		if itemId != currentItemId { hold = nil }
		self.playing = playing
		self.loading = loading
		self.rate = rate
		currentItemId = itemId
		if loadingChanged { delegate?.engine(self, didChangeLoading: loading) }
		if pauseChanged { delegate?.engine(self, didChangePause: !playing) }
		publishPosition(positionSec: positionSec, durationSec: durationSec)
	}

	func publishPosition(positionSec: Double, durationSec: Double) {
		guard !stopped else { return }
		position = positionSec
		duration = durationSec
		if durationSec > 0 && !saidReady {
			saidReady = true
			delegate?.engine(self, didBecomeReadyToSeek: true)
		}
		if let target = heldTarget, abs(positionSec - target) > PlayerConstants.relaySeekSettleSec { return }
		hold = nil
		delegate?.engine(self, didUpdateProgress: positionSec, duration: durationSec, cacheSeconds: 0)
	}

	private var heldTarget: Double? {
		guard let hold, now() - hold.since < PlayerConstants.relaySeekHoldMs else { return nil }
		return hold.target
	}

	// MARK: - Lifecycle

	func start() throws {}
	func shutdown() { stopped = true }
	func destroy() { shutdown() }
	// The session chooses what plays: the screen has no stream to load.
	func loadVideo(config: VideoLoadConfig, force: Bool) {}

	// MARK: - Transport

	func play() { press(.play) }
	func pause() { press(.pause) }
	func requestPlaying(_ playing: Bool) { press(playing ? .play : .pause) }
	func seekTo(position target: Double, exact: Bool) {
		guard !stopped, target.isFinite else { return }
		let clamped = max(0, duration > 0 ? min(target, duration) : target)
		hold = Hold(target: clamped, since: now())
		send(.seek(positionSec: clamped))
	}
	func seekBy(offset: Double) { seekTo(position: getCurrentPosition() + offset, exact: false) }
	func requestSeek(to position: Double) { seekTo(position: position, exact: false) }
	func requestSeek(by offset: Double) { seekBy(offset: offset) }
	func setSpeed(speed: Double) { press(.rate(speed)) }

	private func press(_ action: RelayAction) {
		guard !stopped else { return }
		send(action)
	}

	var intendedPlayState: Bool { playing }
	// The chrome's own speed menu applies a speed before any answer: the audio screen has its own.
	var canChangeSpeed: Bool { false }
	func isPaused() -> Bool { !playing }
	func getCurrentPosition() -> Double { heldTarget ?? position }
	func getDuration() -> Double { duration }
	func getSpeed() -> Double { rate }

	// MARK: - Queue

	func skipToNext() { press(.next) }
	func skipToPrevious() { press(.previous) }

	// MARK: - The audio session's or JS's own: nothing here

	func setMute(_ muted: Bool) {}
	func setNowPlayingMetadata(_ metadata: [String: String], artworkHeaders: [String: String]?) {}
	func setSkipIntervals(forward: Double, backward: Double) {}
	func getSubtitleTracks(completion: @escaping ([[String: Any]]) -> Void) { completion([]) }
	func setSubtitleTrack(_ trackId: Int) {}
	func disableSubtitles() {}
	func getCurrentSubtitleTrack(completion: @escaping (Int) -> Void) { completion(-1) }
	func addSubtitleFile(url: String, select: Bool) {}
	func getAudioTracks(completion: @escaping ([[String: Any]]) -> Void) { completion([]) }
	func setAudioTrack(_ trackId: Int) {}
	func getCurrentAudioTrack(completion: @escaping (Int) -> Void) { completion(-1) }
	func setAudioDelay(_ seconds: Double) {}
	func setVolumeBoost(_ percent: Int) {}
	func setDialogueBoost(_ enabled: Bool) {}
	func setMonoDownmix(_ enabled: Bool) {}
}
