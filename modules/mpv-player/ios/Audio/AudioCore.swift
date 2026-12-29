import Foundation

// The rules of the audio engine, apart from mpv and iOS. It takes commands from the app and signals from the
// player, calls AudioPlayerPort and emits AudioEvents. The shared vectors in e2e/fixtures/audio-engine pin its
// behaviour, and its Kotlin twin (android/.../audio/AudioCore.kt) replays the same files: change both together.
// Not thread safe: the engine calls it from one queue.

struct AudioTrack {
	let id: String
	let url: String
	var headers: [String: String] = [:]
	let title: String
	var artist: String?
	var album: String?
	var artworkUrl: String?
	var artworkHeaders: [String: String]?
	var durationSeconds: Double?
	var volume: Double = 1
	var fastSeek = false

	init(
		id: String, url: String, headers: [String: String] = [:], title: String, artist: String? = nil,
		album: String? = nil, artworkUrl: String? = nil, artworkHeaders: [String: String]? = nil,
		durationSeconds: Double? = nil, volume: Double = 1, fastSeek: Bool = false
	) {
		self.id = id
		self.url = url
		self.headers = headers
		self.title = title
		self.artist = artist
		self.album = album
		self.artworkUrl = artworkUrl
		self.artworkHeaders = artworkHeaders
		self.durationSeconds = durationSeconds
		self.volume = volume
		self.fastSeek = fastSeek
	}
}

enum AudioState: String { case idle, loading, playing, paused, buffering, ended, error }

enum AudioCause: String { case app, remote, interruption }

enum RemoteCommand { case play, pause, toggle, next, previous, seek, skipForward, skipBack }

enum AudioEvent {
	case state(trackId: String?, state: AudioState, playWhenReady: Bool, positionSeconds: Double, durationSeconds: Double, cause: AudioCause)
	case progress(trackId: String, positionSeconds: Double, durationSeconds: Double)
	case seeked(trackId: String, positionSeconds: Double, cause: AudioCause)
	case advanced(fromTrackId: String, fromPositionSeconds: Double, toTrackId: String)
	case ended(trackId: String, positionSeconds: Double)
	/// "next" | "previous" | "play"
	case remoteRequest(request: String, positionSeconds: Double)
	/// "elapsed" | "stopAt"
	case sleepTimer(reason: String, positionSeconds: Double)
	case error(trackId: String?, message: String, positionSeconds: Double)
}

/// What the core asks of the player underneath (mpv).
protocol AudioPlayerPort: AnyObject {
	func load(track: AudioTrack, startSeconds: Double, paused: Bool)
	func setNext(track: AudioTrack?)
	func setPaused(_ paused: Bool)
	func seek(seconds: Double)
	func setSpeed(rate: Double)
	/// 0...1, the track volume times the sleep fade.
	func setVolume(_ volume: Double)
	func stop()
}

final class AudioCore {
	static let nextDidNotStart = "the next track did not start"

	// mpv ends a file the network cut as if it were over. An end further than this from the duration is a cut.
	private static let endMarginSeconds = 5.0

	// A cut file opens again this long before its cut, so an end at the same place comes after some sound: that
	// one is the file's own, its announced duration was wrong.
	private static let cutRewindSeconds = 1.0

	// mpv 0.42 puts a file's own end within 0.26 s of the last one, measured up to 3x.
	private static let sameCutSeconds = 0.5

	// Not owned: the port is the engine, which owns the core and outlives every call it makes into it.
	private unowned let port: AudioPlayerPort
	private let emit: (AudioEvent) -> Void

	private var track: AudioTrack?
	private var next: AudioTrack?

	// Where the file in the player stands. No file at all after a stop, an end or an error.
	private var stopped = false
	private var started = false
	private var loaded = false
	private var buffering = false
	private var ended = false
	private var failed = false

	// The end of a track with a next one armed: that one is taken off the next slot and the advance happens
	// when its file starts. A next track set meanwhile comes after it.
	private var advancingTo: AudioTrack?
	private var advancing: Bool { advancingTo != nil }

	// Where the track was last cut, and opened again.
	private var cutAt: Double?

	// A seek in flight until the player says it is done, and one asked before the file loaded.
	private var seeking = false
	private var seekCause = AudioCause.app
	private var pendingSeek: Double?

	// Where play opens the track again once no file is left, set by a seek after an end, a stop or an error.
	private var resumeFrom: Double?

	private var baseVolume = 1.0
	private var sentVolume = 1.0

	private var stopAt: Double?

	// The last position seen while playing on, so a stop at a position trips only when playback crosses it.
	private var crossedFrom: Double?

	private var sleepRemainingMs: Int64?
	private var sleepFadeMs: Int64 = 0

	private var askPlayAfterPausedMs: Int64?
	private var resumeAfterInterruption = false

	private var lastState: (String?, AudioState, Bool)?

	private(set) var playWhenReady = false
	private(set) var positionSeconds = 0.0
	private(set) var durationSeconds = 0.0
	private(set) var rate = 1.0

	var trackId: String? { track?.id }
	var nextTrackId: String? { next?.id }
	var sleepTimerRemainingMs: Int64? { sleepRemainingMs }
	/// The track the player is opening after the end of the last one, until it starts.
	var advancingTrackId: String? { advancingTo?.id }

	var state: AudioState {
		if track == nil || stopped { return .idle }
		if failed { return .error }
		if ended { return .ended }
		if !loaded { return .loading }
		if !playWhenReady { return .paused }
		if buffering { return .buffering }
		return .playing
	}

	/// No file left in the player: play opens the track again.
	private var fileGone: Bool { stopped || ended || failed }

	init(port: AudioPlayerPort, emit: @escaping (AudioEvent) -> Void) {
		self.port = port
		self.emit = emit
	}

	// MARK: Commands

	func load(_ track: AudioTrack, startSeconds: Double, play: Bool, rate: Double) {
		if rate != self.rate {
			self.rate = rate
			port.setSpeed(rate: rate)
		}
		self.track = track
		next = nil
		cutAt = nil
		resumeAfterInterruption = false
		baseVolume = Self.clampVolume(track.volume)
		sendVolume()
		open(max(0, startSeconds), play: play)
		stopAt = nil
		publishState(.app)
	}

	func setNext(_ track: AudioTrack?) {
		next = track
		port.setNext(track: track)
	}

	func play(cause: AudioCause = .app) {
		if cause != .interruption { resumeAfterInterruption = false }
		guard track != nil else { return }
		if fileGone {
			// Asked for again after a failure, the network can cut it at the same place once more.
			if failed { cutAt = nil }
			// Rule 2: after the end, play starts again from 0, or from where a seek after it put the track.
			open(resumeFrom ?? (ended ? 0 : positionSeconds), play: true)
			publishState(cause)
			return
		}
		if playWhenReady { return }
		playWhenReady = true
		port.setPaused(false)
		publishState(cause)
	}

	func pause(cause: AudioCause = .app) {
		if cause != .interruption { resumeAfterInterruption = false }
		guard track != nil, !fileGone, playWhenReady else { return }
		playWhenReady = false
		port.setPaused(true)
		publishState(cause)
	}

	func seekTo(_ seconds: Double, cause: AudioCause = .app) {
		// The track ended and the next one is opening: the seek would land on the next file.
		guard let current = track, !advancing else { return }
		var target = max(0, seconds)
		if durationSeconds > 0 { target = min(target, durationSeconds) }
		positionSeconds = target
		crossedFrom = nil
		if fileGone {
			resumeFrom = target
			emit(.seeked(trackId: current.id, positionSeconds: target, cause: cause))
			return
		}
		seekCause = cause
		if !loaded {
			pendingSeek = target
			return
		}
		seeking = true
		port.seek(seconds: target)
	}

	func seekBy(_ seconds: Double, cause: AudioCause = .app) {
		seekTo(positionSeconds + seconds, cause: cause)
	}

	func setRate(_ rate: Double) {
		if rate == self.rate { return }
		self.rate = rate
		port.setSpeed(rate: rate)
	}

	func setVolume(_ volume: Double) {
		baseVolume = Self.clampVolume(volume)
		sendVolume()
	}

	func setStopAt(_ seconds: Double?) {
		stopAt = seconds
	}

	func setSleepTimer(durationMs: Int64?, fadeMs: Int64) {
		// Below zero it is already over, and a count from Int64.min would overflow at the next tick.
		sleepRemainingMs = durationMs.map { max(0, $0) }
		sleepFadeMs = max(0, fadeMs)
		// A cancelled timer leaves no fade behind.
		sendVolume()
	}

	func setAskPlayAfterPausedMs(_ ms: Int64?) {
		askPlayAfterPausedMs = ms
	}

	/// A command from the lock screen, a headset or a car: carried out at once (rule 4).
	func remote(_ command: RemoteCommand, value: Double? = nil, pausedForMs: Int64 = 0) {
		switch command {
		case .play: remotePlay(pausedForMs)
		case .pause: pause(cause: .remote)
		case .toggle: if playWhenReady { pause(cause: .remote) } else { remotePlay(pausedForMs) }
		case .next: emit(.remoteRequest(request: "next", positionSeconds: positionSeconds))
		case .previous: emit(.remoteRequest(request: "previous", positionSeconds: positionSeconds))
		case .seek: if let value { seekTo(value, cause: .remote) }
		case .skipForward: if let value { seekBy(value, cause: .remote) }
		case .skipBack: if let value { seekBy(-value, cause: .remote) }
		}
	}

	private func remotePlay(_ pausedForMs: Int64) {
		guard track != nil, !playWhenReady else { return }
		// After a long pause the app rewinds first (a book): playing here would be heard, then jump back.
		if let ask = askPlayAfterPausedMs, pausedForMs >= ask {
			emit(.remoteRequest(request: "play", positionSeconds: positionSeconds))
			return
		}
		play(cause: .remote)
	}

	/// A call or another app took the sound; its end resumes only what was playing, and only when told to.
	func interruption(began: Bool, shouldResume: Bool = false) {
		if began {
			let wasPlaying = playWhenReady && !fileGone
			pause(cause: .interruption)
			resumeAfterInterruption = wasPlaying
			return
		}
		let resume = resumeAfterInterruption && shouldResume
		resumeAfterInterruption = false
		if resume { play(cause: .interruption) }
	}

	func stop(cause: AudioCause = .app) {
		guard track != nil, !stopped else { return }
		// A fade cut short would leave the volume down for the next open: given back while the player is ours.
		sleepRemainingMs = nil
		sendVolume()
		port.stop()
		stopped = true
		playWhenReady = false
		resumeAfterInterruption = false
		next = nil
		clearFile()
		stopAt = nil
		publishState(cause)
	}

	// MARK: Signals from the player

	func onFileStarted(trackId: String) {
		if advancing {
			advance()
			started = true
			publishState(.app)
			return
		}
		if trackId == track?.id, !fileGone { started = true }
	}

	func onFileLoaded(trackId: String, durationSeconds: Double) {
		guard trackId == track?.id, !fileGone, started else { return }
		loaded = true
		if durationSeconds > 0 { self.durationSeconds = durationSeconds }
		if var target = pendingSeek {
			pendingSeek = nil
			if self.durationSeconds > 0 { target = min(target, self.durationSeconds) }
			positionSeconds = target
			seeking = true
			port.seek(seconds: target)
		}
		publishState(.app)
	}

	func onPosition(_ seconds: Double) {
		// Rule 3: nothing from before a seek, nor from the file a load replaced.
		guard started, !fileGone, !seeking, pendingSeek == nil, !advancing else { return }
		positionSeconds = seconds
		// Played past its last cut, the file does not end there: another end at that place is a new cut.
		if let cut = cutAt, seconds > cut + Self.sameCutSeconds { cutAt = nil }
		let from = crossedFrom
		crossedFrom = seconds
		guard let at = stopAt, let from, from < at, seconds >= at else { return }
		stopAt = nil
		if playWhenReady {
			pause(cause: .app)
			emit(.sleepTimer(reason: "stopAt", positionSeconds: positionSeconds))
		}
	}

	func onBuffering(_ on: Bool) {
		if fileGone { return }
		buffering = on
		publishState(.app)
	}

	/// `arrived` is false when the engine stopped waiting: the player can be anywhere. `at` is where it landed,
	/// a little off the target; nil when it cannot tell.
	func onSeekDone(arrived: Bool = true, at landed: Double? = nil) {
		// The player also says so when a file starts playing: only a seek in flight is done here.
		guard seeking else { return }
		seeking = false
		// Playback goes on from there: a stop between here and the next position is crossed.
		if arrived { crossedFrom = landed ?? positionSeconds }
		guard let current = track else { return }
		emit(.seeked(trackId: current.id, positionSeconds: positionSeconds, cause: seekCause))
	}

	func onEndFile(eof: Bool, message: String? = nil) {
		// An end before the file started belongs to the file a load replaced; one without a reason was asked for.
		guard started, !fileGone, !advancing, let current = track else { return }
		if !eof {
			if let message { fail(message) }
			return
		}
		if wasCut {
			cutAt = positionSeconds
			open(max(0, positionSeconds - Self.cutRewindSeconds), play: playWhenReady)
			publishState(.app)
			return
		}
		if let next {
			advancingTo = next
			self.next = nil
			return
		}
		ended = true
		playWhenReady = false
		clearFile()
		publishState(.app)
		emit(.ended(trackId: current.id, positionSeconds: positionSeconds))
	}

	func onIdle() {
		guard advancing else { return }
		// The next track never started: say so for that track, never a silence.
		advance()
		fail(Self.nextDidNotStart)
	}

	/// The native 1 s clock, running only while play is asked. Progress and the sleep timer count played time.
	func onTick(elapsedMs: Int64) {
		// Between two tracks nothing plays, for as long as the next file takes to open.
		guard state == .playing, !advancing, let current = track else { return }
		if !seeking {
			emit(.progress(trackId: current.id, positionSeconds: positionSeconds, durationSeconds: durationSeconds))
		}
		guard let remaining = sleepRemainingMs else { return }
		let left = remaining - elapsedMs
		sleepRemainingMs = left
		sendVolume()
		if left <= 0 {
			sleepRemainingMs = nil
			pause(cause: .app)
			emit(.sleepTimer(reason: "elapsed", positionSeconds: positionSeconds))
			sendVolume()
		}
	}

	// MARK: Internals

	private static func clampVolume(_ volume: Double) -> Double { min(max(volume, 0), 1) }

	private func open(_ startSeconds: Double, play: Bool) {
		guard let current = track else { return }
		clearFile()
		stopped = false
		ended = false
		failed = false
		playWhenReady = play
		positionSeconds = startSeconds
		durationSeconds = current.durationSeconds ?? 0
		port.load(track: current, startSeconds: startSeconds, paused: !play)
		// The load replaced the player's whole list, the next track with it.
		if let next { port.setNext(track: next) }
	}

	/// An end far from the duration, and not where the file already ended once. mpv only guesses the duration of some
	/// files, so the end has to be far from the server's too. A file on the device has no network to lose.
	private var wasCut: Bool {
		guard let track, !track.url.hasPrefix("file://") else { return false }
		let duration = min(durationSeconds, track.durationSeconds ?? durationSeconds)
		guard duration - positionSeconds > Self.endMarginSeconds else { return false }
		return cutAt.map { abs(positionSeconds - $0) > Self.sameCutSeconds } ?? true
	}

	private func clearFile() {
		started = false
		loaded = false
		buffering = false
		advancingTo = nil
		seeking = false
		pendingSeek = nil
		resumeFrom = nil
		crossedFrom = nil
	}

	private func advance() {
		guard let from = track, let to = advancingTo else { return }
		let fromPosition = positionSeconds
		advancingTo = nil
		cutAt = nil
		track = to
		started = false
		loaded = false
		buffering = false
		// A seek or a stop at a position belonged to the track that ended.
		seeking = false
		pendingSeek = nil
		stopAt = nil
		crossedFrom = nil
		positionSeconds = 0
		durationSeconds = to.durationSeconds ?? 0
		baseVolume = Self.clampVolume(to.volume)
		sendVolume()
		emit(.advanced(fromTrackId: from.id, fromPositionSeconds: fromPosition, toTrackId: to.id))
	}

	private func fail(_ message: String) {
		guard let current = track else { return }
		failed = true
		playWhenReady = false
		// The player goes on by itself to the file behind a failed one: taken off it, and armed again by the next open.
		if next != nil { port.setNext(track: nil) }
		let position = positionSeconds
		clearFile()
		publishState(.app)
		emit(.error(trackId: current.id, message: message, positionSeconds: position))
	}

	/// The track volume times the sleep fade, sent only when it changes.
	private func sendVolume() {
		var fade = 1.0
		if let remaining = sleepRemainingMs, sleepFadeMs > 0, remaining < sleepFadeMs {
			fade = max(0, Double(remaining) / Double(sleepFadeMs))
		}
		let volume = baseVolume * fade
		if volume == sentVolume { return }
		sentVolume = volume
		port.setVolume(volume)
	}

	private func publishState(_ cause: AudioCause) {
		let now = (trackId, state, playWhenReady)
		if let last = lastState, last.0 == now.0, last.1 == now.1, last.2 == now.2 { return }
		lastState = now
		emit(.state(
			trackId: trackId, state: state, playWhenReady: playWhenReady,
			positionSeconds: positionSeconds, durationSeconds: durationSeconds, cause: cause
		))
	}
}
