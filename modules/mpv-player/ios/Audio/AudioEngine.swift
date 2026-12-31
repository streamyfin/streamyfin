import AVFoundation
import Foundation
import MPVKit

/// The audio engine: AudioCore on an mpv with no picture, the lock screen and the audio session. It holds the
/// track that plays and the next one, nothing more; the app's audio session decides the rest. Everything runs
/// on one queue of its own, so lock screen and headset commands are carried out even when JS is busy (rule 4
/// of the core). The Android twin is android/.../audio/AudioEngine.kt.
final class AudioEngine: AudioPlayerPort {
	/// The error of a load when mpv did not start.
	static let mpvDidNotStart = "mpv did not start"
	static let serverNotTrusted = "the server's certificate is not trusted"

	private static let tickInterval: TimeInterval = 1

	// A seek's restart lands near its target. One far from it is the file's own start, which mpv also reports
	// as a restart: taken for the seek, the positions from 0 would follow it.
	private static let seekLandedToleranceSeconds = 3.0

	// With no restart near the target by then (a stream that cannot seek), the seek is taken as done so
	// positions flow again.
	private static let seekDoneTimeout: TimeInterval = 10

	private let queue = DispatchQueue(label: "streamyfin.audio-engine", qos: .userInitiated)
	private let emit: (AudioEvent) -> Void
	private(set) var core: AudioCore!

	// Engine queue: mpv and what it plays.
	private var mpv: OpaquePointer?
	private var mpvVersion: String?
	private var tracks: [String: AudioTrack] = [:]
	private var entryTracks = AudioEntries()
	private var nextEntryId: Int64?
	private var currentHeaders: [String: String] = [:]
	private lazy var fastSeek = AudioFastSeek { [weak self] value in
		guard let self, let handle = self.mpv else { return }
		self.setProperty(handle, AudioFastSeek.option, value)
	}

	// What the core asked for last. The first load starts mpv after the core sent both, so they are set then.
	private var requestedSpeed = 1.0
	private var requestedVolume = 1.0

	// A next track whose headers differ from the playing one's is not queued in mpv: the headers are global,
	// so it loads when the playing one ends, and the idle in between is not an end. One that seeks another way waits
	// here too, until the playing one is open (AudioFastSeek).
	private var deferredNext: AudioTrack?
	private var awaitingDeferred = false

	// The https check, as the video player's; tls-ca-file is global, like the headers.
	private var tls = AudioTls()
	// What the last replacing loadfile opened, or the queued file started since: a TLS failure on it is retried once.
	private var openedLoad: (entryId: Int64, track: AudioTrack, startSeconds: Double)?
	// Counts the opens and the stops, so a refusal or a CA check that comes late knows whether its track is still the
	// one opening.
	private var opens = 0

	private var seekTarget: Double?
	private var seekTimeout: DispatchWorkItem?

	private var clock: DispatchSourceTimer?
	private var lastTickAt: TimeInterval = 0
	private var pausedAt: TimeInterval?
	private var wasPlaying = false
	private var syncScheduled = false
	private var metadataPending = false
	private var publishedTrackId: String?
	private var released = false

	private var kind = "music"
	private var skipBackSeconds = 15.0
	private var skipForwardSeconds = 15.0
	private var nowPlayingOverride: (trackId: String?, title: String, artist: String?, album: String?, artworkUrl: String?, artworkHeaders: [String: String]?)?
	private var commandsReady = false
	private var sessionObservers: [NSObjectProtocol] = []

	#if DEBUG
	/// Debug builds only (AudioEngineProbe): every mpv position, and mpv's info log, which carries the URL and
	/// so never reaches Logger. Set before the first load.
	var debugPositions: ((Double) -> Void)?
	var debugLog: ((String, String) -> Void)?
	#endif

	// What JS reads synchronously (getSnapshot), written on the engine queue.
	private let publishedLock = NSLock()
	private var published: [String: Any]?

	init(emit: @escaping (AudioEvent) -> Void) {
		self.emit = emit
		core = AudioCore(port: self) { [weak self] event in self?.onCoreEvent(event) }
		observeAudioSession()
	}

	/// Runs `work` on the engine queue, where the core lives.
	func perform(_ work: @escaping (AudioCore) -> Void) {
		queue.async { [weak self] in
			guard let self, !self.released else { return }
			work(self.core)
			// A command can change what JS reads (the next track, the rate, the timer) with no event to say so.
			self.scheduleSync()
		}
	}

	/// What the engine last published; nil before the first load.
	func snapshot() -> [String: Any]? {
		publishedLock.lock()
		defer { publishedLock.unlock() }
		return published
	}

	private func publish() {
		guard let trackId = core.trackId else { return }
		let record: [String: Any] = [
			"trackId": trackId,
			"nextTrackId": core.nextTrackId as Any? ?? NSNull(),
			"state": core.state.rawValue,
			"playWhenReady": core.playWhenReady,
			"positionSeconds": core.positionSeconds,
			"durationSeconds": core.durationSeconds,
			"rate": core.rate,
			"sleepTimerRemainingMs": core.sleepTimerRemainingMs.map(Double.init) as Any? ?? NSNull(),
		]
		publishedLock.lock()
		published = record
		publishedLock.unlock()
	}

	// MARK: - Settings from the app

	/// `kind` is "music" or "book": a book gets the two jumps and the spoken audio mode.
	func setRemoteControls(kind: String, skipBackSeconds: Double, skipForwardSeconds: Double, askPlayAfterPausedMs: Int?) {
		queue.async { [weak self] in
			guard let self else { return }
			self.kind = kind
			self.skipBackSeconds = skipBackSeconds
			self.skipForwardSeconds = skipForwardSeconds
			self.core.setAskPlayAfterPausedMs(askPlayAfterPausedMs.map(Int64.init))
			if self.commandsReady { self.setUpRemoteCommands(takingOver: false) }
		}
	}

	/// What the lock screen shows for the playing track (a book shows its chapter); a new track clears it.
	func setNowPlaying(title: String, artist: String?, album: String?, artworkUrl: String?, artworkHeaders: [String: String]?) {
		queue.async { [weak self] in
			guard let self else { return }
			self.nowPlayingOverride = (self.core.trackId, title, artist, album, artworkUrl, artworkHeaders)
			self.metadataPending = true
			self.scheduleSync()
		}
	}

	/// Stops and frees mpv. The block holds the engine until mpv's callback, which points at it unretained, is
	/// cleared. The core keeps the engine as its port, so one engine lives as long as the module that made it.
	func release() {
		queue.async {
			guard !self.released else { return }
			self.core.stop(cause: .app)
			self.released = true
			self.stopClock()
			self.sessionObservers.forEach(NotificationCenter.default.removeObserver)
			self.sessionObservers = []
			guard let handle = self.mpv else { return }
			self.mpv = nil
			mpv_set_wakeup_callback(handle, nil, nil)
			Self.quitAndDrain(handle)
			// Off the main thread, like the video player (.claude/learned-facts/mpv-tvos-player-exit-freeze.md).
			DispatchQueue.global(qos: .userInitiated).async { mpv_terminate_destroy(handle) }
		}
	}

	// MARK: - AudioPlayerPort, called by the core on the engine queue

	func load(track: AudioTrack, startSeconds: Double, paused: Bool) {
		tracks = [track.id: track]
		// Only another track clears what the app set: the same one opened again (after a stop, an end or an error)
		// keeps its chapter title.
		if nowPlayingOverride?.trackId != track.id { nowPlayingOverride = nil }
		// Every open shows the track again: a stop cleared the lock screen, the same id or not.
		metadataPending = true
		guard let handle = mpv ?? startMpv() else {
			queue.async { [weak self] in
				self?.core.onFileStarted(trackId: track.id)
				self?.core.onEndFile(eof: false, message: Self.mpvDidNotStart)
			}
			return
		}
		entryTracks.dropAll()
		nextEntryId = nil
		deferredNext = nil
		awaitingDeferred = false
		clearSeek()
		// Active, it stops the other apps: a load that stays paused waits for the play, which asks for it (setPaused).
		if !paused { activateSession() }
		// Before open(), which can wait on a TLS handshake: taken after it, the lock screen would be a video's by then.
		if !commandsReady { setUpRemoteCommands() }
		open(handle, track, startSeconds: startSeconds, paused: paused)
	}

	func setNext(track: AudioTrack?) {
		// The one playing and the one opening: a long queue would leave every track it armed here.
		tracks = tracks.filter { $0.key == core.trackId || $0.key == core.advancingTrackId }
		if let track { tracks[track.id] = track }
		guard let handle = mpv else { return }
		let seeksAsSet = fastSeek.queue(track?.fastSeek)
		deferredNext = nil
		if let id = nextEntryId, let index = indexOfEntry(handle, id) {
			command(handle, ["playlist-remove", String(index)])
		}
		nextEntryId = nil
		guard let track else { return }
		// Without a current entry mpv has run out of files, and an append starts nothing: the end of the last one is on its way.
		let ranOut = (int64(handle, "playlist-current-pos") ?? 0) < 0
		if !seeksAsSet || ranOut || track.headers != currentHeaders || !tls.canQueueBehind(next: track.url) {
			deferredNext = track
			return
		}
		command(handle, Self.loadfileCommand(url: track.url, flags: "append", options: nil, mpvVersion: mpvVersion))
		let count = int64(handle, "playlist-count") ?? 0
		guard count > 0, let id = int64(handle, "playlist/\(count - 1)/id") else { return }
		entryTracks.queued(id, track: track.id)
		nextEntryId = id
	}

	func setPaused(_ paused: Bool) {
		guard let handle = mpv else { return }
		// Active first, then unpause, or the audio unit fails to start against an inactive session.
		if !paused { activateSession() }
		setProperty(handle, "pause", paused ? "yes" : "no")
	}

	func seek(seconds: Double) {
		guard let handle = mpv else { return }
		seekTarget = seconds
		seekTimeout?.cancel()
		let timeout = DispatchWorkItem { [weak self] in
			guard let self, self.seekTarget != nil else { return }
			Logger.shared.log("Audio: no restart near the seek target, taking the seek as done", type: "Info")
			self.seekTarget = nil
			self.core.onSeekDone(arrived: false)
		}
		seekTimeout = timeout
		queue.asyncAfter(deadline: .now() + Self.seekDoneTimeout, execute: timeout)
		command(handle, ["seek", String(seconds), "absolute"])
	}

	func setSpeed(rate: Double) {
		requestedSpeed = rate
		guard let handle = mpv else { return }
		setProperty(handle, "speed", String(rate))
	}

	func setVolume(_ volume: Double) {
		requestedVolume = volume
		guard let handle = mpv else { return }
		setProperty(handle, "volume", String(AudioMpv.volume(gain: volume)))
	}

	func stop() {
		opens += 1
		if let handle = mpv { command(handle, ["stop"]) }
		entryTracks.dropAll()
		nextEntryId = nil
		deferredNext = nil
		awaitingDeferred = false
		clearSeek()
		stopClock()
		commandsReady = false
		// This can run late, behind a TLS handshake of open(): a video started meanwhile keeps its lock screen and
		// its sound.
		let purpose = sessionPurpose
		DispatchQueue.main.async {
			MPVNowPlayingManager.shared.cleanupRemoteCommands(for: purpose)
			MPVNowPlayingManager.shared.clear(for: purpose)
		}
		// Others (a podcast app) may play again.
		PlayerAudioSession.shared.tearDown(for: purpose)
	}

	// MARK: - mpv

	/// From mpv 0.38 an index comes before the per-file options (-1: the flags decide); before, they came third.
	static func loadfileCommand(url: String, flags: String, options: String?, mpvVersion: String?) -> [String] {
		guard let options else { return ["loadfile", url, flags] }
		return versionAtLeast(mpvVersion, 0, 38) ? ["loadfile", url, flags, "-1", options] : ["loadfile", url, flags, options]
	}

	static func versionAtLeast(_ version: String?, _ major: Int, _ minor: Int) -> Bool {
		guard let version, let range = version.range(of: #"\d+\.\d+"#, options: .regularExpression) else { return true }
		let parts = version[range].split(separator: ".").compactMap { Int($0) }
		guard parts.count == 2 else { return true }
		return parts[0] > major || (parts[0] == major && parts[1] >= minor)
	}

	private func startMpv() -> OpaquePointer? {
		guard let handle = mpv_create() else {
			Logger.shared.log("Audio: mpv_create failed", type: "Error")
			return nil
		}
		#if DEBUG
		mpv_request_log_messages(handle, debugLog == nil ? "warn" : "info")
		#else
		mpv_request_log_messages(handle, "warn")
		#endif
		// No picture: no video track, no output, no cover art shown as video.
		let options = [
			("vid", "no"), ("vo", "null"), ("audio-display", "no"), ("force-window", "no"), ("ao", "audiounit"),
			("idle", "yes"), ("keep-open", "no"),
			// The next track plays without a gap and opens ahead of time.
			("gapless-audio", "weak"), ("prefetch-playlist", "yes"), ("audio-pitch-correction", "yes"),
		] + AudioMpv.cacheOptions
		for (name, value) in options {
			if mpv_set_option_string(handle, name, value) < 0 {
				Logger.shared.log("Audio: mpv refused \(name)=\(value)", type: "Warn")
			}
		}
		// https certificates are checked from the start; each load then names the CAs iOS trusts for its server.
		AudioTls.configureAtCreate({ mpv_set_option_string(handle, $0, $1) }) { Logger.shared.log("Audio: \($0)", type: "Warn") }
		let status = mpv_initialize(handle)
		guard status >= 0 else {
			Logger.shared.log("Audio: mpv_initialize failed (\(status))", type: "Error")
			mpv_terminate_destroy(handle)
			return nil
		}
		setProperty(handle, "speed", String(requestedSpeed))
		setProperty(handle, "volume", String(AudioMpv.volume(gain: requestedVolume)))
		mpv_observe_property(handle, 0, "time-pos", MPV_FORMAT_DOUBLE)
		mpv_observe_property(handle, 0, "paused-for-cache", MPV_FORMAT_FLAG)
		mpvVersion = string(handle, "mpv-version")
		Logger.shared.log("Audio: mpv started (\(mpvVersion ?? "unknown version"))", type: "Info")
		mpv = handle
		// Unretained: release() clears the callback before the engine can go.
		mpv_set_wakeup_callback(handle, { context in
			guard let context else { return }
			Unmanaged<AudioEngine>.fromOpaque(context).takeUnretainedValue().processEvents()
		}, Unmanaged.passUnretained(self).toOpaque())
		return handle
	}

	private func open(_ handle: OpaquePointer, _ track: AudioTrack, startSeconds: Double, paused: Bool?) {
		opens += 1
		let thisOpen = opens
		// Before the headers: they are global, and the file playing until this load must not carry them.
		// Can wait on a TLS handshake with the server, on this queue, as the video player waits on its own.
		let outcome = tls.prepare(
			url: track.url,
			caFile: { MpvTrustAnchors.shared.caFile(for: $0) },
			isCurrent: { [weak self] in self?.mpv == handle },
			{ mpv_set_property_string(handle, $0, $1) }
		) { Logger.shared.log("Audio: \($0)", type: "Warn") }
		guard outcome == .proceed else {
			openedLoad = nil
			guard outcome == .refused else { return }
			// The file this load was to replace stops too: what plays is the refused track's, as for any failed track.
			command(handle, ["stop"])
			Logger.shared.log("Audio: track refused, its server is not trusted", type: "Error")
			queue.async { [weak self] in
				// A load queued during the check opened since, and the start of its file may already be read:
				// the core takes an end without a track for the current one, so the refusal would fail it.
				guard let self, self.opens == thisOpen else { return }
				self.awaitingDeferred = false
				self.core.onFileStarted(trackId: track.id)
				self.core.onEndFile(eof: false, message: Self.serverNotTrusted)
			}
			return
		}
		updateHeaders(handle, track.headers)
		if let paused { setProperty(handle, "pause", paused ? "yes" : "no") }
		issueLoad(handle, track, startSeconds: startSeconds)
	}

	private func issueLoad(_ handle: OpaquePointer, _ track: AudioTrack, startSeconds: Double) {
		fastSeek.load(track.fastSeek)
		// The start is an option of this file: as a global property it would also apply to the next one.
		let options = startSeconds > 0 ? "start=\(startSeconds)" : nil
		command(handle, Self.loadfileCommand(url: track.url, flags: "replace", options: options, mpvVersion: mpvVersion))
		if let id = int64(handle, "playlist/0/id") {
			// The replace dropped every other entry: a start of one of them read late is no queued file.
			entryTracks.replaced(by: id, track: track.id)
			openedLoad = (id, track, startSeconds)
		} else {
			entryTracks.dropAll()
			openedLoad = nil
			Logger.shared.log("Audio: no playlist entry id after loadfile", type: "Warn")
		}
	}

	/// A load, or a file queued behind it, that failed on a cached CA file (the server changed its certificate) goes once
	/// more with fresh CAs, or fails with `message`. True when it takes the failure over: a server that is down takes ten
	/// seconds to give up on, and this queue carries the lock screen's commands, so it is asked elsewhere.
	private func retryAfterTlsFailure(entryId: Int64, message: String) -> Bool {
		guard let handle = mpv, let opened = openedLoad, opened.entryId == entryId,
		      tls.shouldRetry(url: opened.track.url), let url = URL(string: opened.track.url)
		else { return false }
		// mpv would go on to the file queued behind this one.
		command(handle, ["stop"])
		entryTracks.dropAll()
		nextEntryId = nil
		let thisOpen = opens
		MpvTrustAnchors.shared.refreshIfChanged(for: url, previousAnchors: tls.anchors, on: queue) { [weak self] refreshed in
			guard let self, self.mpv == handle, self.opens == thisOpen else { return }
			guard let refreshed, let caFile = refreshed.path,
			      MpvTlsOptions.apply(caFile: caFile, verify: true, { mpv_set_property_string(handle, $0, $1) },
			                          warn: { Logger.shared.log("Audio: \($0)", type: "Warn") })
			else {
				self.core.onEndFile(eof: false, message: message)
				return
			}
			self.tls.refreshed(anchors: refreshed.anchors)
			Logger.shared.log("Audio: retrying the track after refreshing the CA file for mpv", type: "Info")
			self.issueLoad(handle, opened.track, startSeconds: opened.startSeconds)
			// The stop dropped the track queued behind it: queued again.
			if let next = self.core.nextTrackId.flatMap({ self.tracks[$0] }) { self.setNext(track: next) }
		}
		return true
	}

	/// Same encoding as the video player: a comma separated string list, cleared first. Never logged.
	private func updateHeaders(_ handle: OpaquePointer, _ headers: [String: String]) {
		currentHeaders = headers
		setProperty(handle, "http-header-fields", "")
		guard !headers.isEmpty else { return }
		setProperty(handle, "http-header-fields", headers.map { "\($0.key): \($0.value)" }.joined(separator: ","))
	}

	private var sessionPurpose: PlayerAudioSession.Purpose { kind == "book" ? .spokenAudio : .music }

	private func activateSession() {
		PlayerAudioSession.shared.activate(for: sessionPurpose)
		// Off main, as the video player does before it opens or restarts the audio output.
		PlayerAudioSession.shared.waitForPendingChanges()
	}

	private func indexOfEntry(_ handle: OpaquePointer, _ id: Int64) -> Int? {
		let count = Int(int64(handle, "playlist-count") ?? 0)
		return (0 ..< count).first { int64(handle, "playlist/\($0)/id") == id }
	}

	private func clearSeek() {
		seekTarget = nil
		seekTimeout?.cancel()
		seekTimeout = nil
	}

	private func processEvents() {
		queue.async { [weak self] in
			guard let self else { return }
			while let handle = self.mpv, let pointer = mpv_wait_event(handle, 0) {
				let event = pointer.pointee
				if event.event_id == MPV_EVENT_NONE { break }
				self.handle(event)
				if event.event_id == MPV_EVENT_SHUTDOWN { break }
			}
		}
	}

	private func handle(_ event: mpv_event) {
		switch event.event_id {
		case MPV_EVENT_START_FILE:
			let entry = event.data?.assumingMemoryBound(to: mpv_event_start_file.self).pointee.playlist_entry_id
			entryTracks.fileStarted(entry)
			// An entry a replace or a stop dropped, started before mpv read the command: no track's start.
			if let entry, entryTracks.isDropped(entry) { return }
			if let entry, entry == nextEntryId { nextEntryId = nil }
			// A file queued behind the opened one: a TLS failure on it is retried as on a load of its own.
			if let entry, entry != openedLoad?.entryId, let queued = entryTracks[entry].flatMap({ tracks[$0] }) {
				openedLoad = (entry, queued, 0)
				tls.queuedFileStarted()
			}
			awaitingDeferred = false
			fastSeek.started()
			guard let trackId = entry.flatMap({ entryTracks[$0] }) ?? core.nextTrackId ?? core.trackId else { return }
			core.onFileStarted(trackId: trackId)
		case MPV_EVENT_FILE_LOADED:
			guard !entryTracks.droppedFileOpen else { return }
			tls.fileDidOpen()
			fastSeek.loaded()
			// One held until this file was open; it stays held when something else keeps it.
			if let deferredNext { setNext(track: deferredNext) }
			guard let handle = mpv, let trackId = core.trackId else { return }
			core.onFileLoaded(trackId: trackId, durationSeconds: double(handle, "duration") ?? 0)
		case MPV_EVENT_END_FILE:
			// mpv moved on to an entry a replace dropped since (a retry of the file before it): its end is no track's.
			guard let end = event.data?.assumingMemoryBound(to: mpv_event_end_file.self).pointee,
			      !entryTracks.isDropped(end.playlist_entry_id)
			else { return }
			if end.reason == MPV_END_FILE_REASON_EOF {
				onEof()
			} else if end.reason == MPV_END_FILE_REASON_ERROR {
				let message = String(cString: mpv_error_string(end.error))
				if retryAfterTlsFailure(entryId: end.playlist_entry_id, message: message) { return }
				core.onEndFile(eof: false, message: message)
			}
			// A stop, a quit or a replace was asked for: the core already knows.
		case MPV_EVENT_PLAYBACK_RESTART:
			guard !entryTracks.droppedFileOpen else { return }
			onRestart()
		case MPV_EVENT_IDLE:
			// The idle between a track and the one loaded after it is no end.
			if !awaitingDeferred { core.onIdle() }
		case MPV_EVENT_AUDIO_RECONFIG:
			// MPVKit leaves the session alone when mpv opens its audio output, unless it does not find ours in place
			// (a player closing just reset it): it then sets up its own, playback with MixWithOthers, moviePlayback.
			// Mixable, the app is not the Now Playing app: a headset press goes to the app that played before (#442),
			// the lock screen drops a paused track. Ours goes back on while play is asked only, so a load that stays
			// paused never stops other apps. Not waited on: the output is open, and this queue carries the lock
			// screen's commands. Most of the time this is a repeat, which costs nothing.
			guard core.playWhenReady else { return }
			PlayerAudioSession.shared.activate(for: sessionPurpose)
		case MPV_EVENT_PROPERTY_CHANGE:
			guard !entryTracks.droppedFileOpen,
			      let property = event.data?.assumingMemoryBound(to: mpv_event_property.self).pointee,
			      let data = property.data else { return }
			switch String(cString: property.name) {
			case "time-pos" where property.format == MPV_FORMAT_DOUBLE:
				let position = data.assumingMemoryBound(to: Double.self).pointee
				#if DEBUG
				debugPositions?(position)
				#endif
				core.onPosition(position)
			case "paused-for-cache" where property.format == MPV_FORMAT_FLAG:
				core.onBuffering(data.assumingMemoryBound(to: Int32.self).pointee != 0)
			default:
				break
			}
		case MPV_EVENT_LOG_MESSAGE:
			guard let message = event.data?.assumingMemoryBound(to: mpv_event_log_message.self).pointee else { return }
			// A stream mpv cannot open is written whole, the session's token in its query: masked before any log.
			let text = LogRedaction.redactCredentials(
				String(cString: message.text).trimmingCharacters(in: .whitespacesAndNewlines)
			)
			#if DEBUG
			if let debugLog {
				debugLog(String(cString: message.prefix), text)
				if message.log_level.rawValue > MPV_LOG_LEVEL_WARN.rawValue { return }
			}
			#endif
			let level = message.log_level.rawValue <= MPV_LOG_LEVEL_ERROR.rawValue ? "Error" : "Warn"
			Logger.shared.log("Audio mpv[\(String(cString: message.prefix))] \(text)", type: level)
		default:
			break
		}
	}

	private func onEof() {
		fastSeek.closed()
		let deferred = deferredNext
		core.onEndFile(eof: true)
		// The queued next track is now the one opening: a setNext from here on queues the one after it.
		if core.advancingTrackId != nil { nextEntryId = nil }
		guard let deferred, core.advancingTrackId == deferred.id, let handle = mpv else { return }
		deferredNext = nil
		awaitingDeferred = true
		open(handle, deferred, startSeconds: 0, paused: nil)
	}

	private func onRestart() {
		var landed: Double?
		if let target = seekTarget {
			landed = mpv.flatMap { double($0, "time-pos") }
			if let landed, abs(landed - target) > Self.seekLandedToleranceSeconds { return }
			clearSeek()
		}
		core.onSeekDone(at: landed)
	}

	// MARK: - Events, the clock and the lock screen

	private func onCoreEvent(_ event: AudioEvent) {
		// What the app set ends with its track: once another one plays, opening the first again shows its own title.
		if case let .advanced(_, _, toTrackId) = event, nowPlayingOverride?.trackId != toTrackId { nowPlayingOverride = nil }
		// Over without a stop: a video can take the lock screen from here, so the next load takes it back.
		switch event {
		case .ended, .error: commandsReady = false
		default: break
		}
		emit(event)
		scheduleSync()
	}

	private func scheduleSync() {
		guard !syncScheduled else { return }
		syncScheduled = true
		queue.async { [weak self] in
			guard let self else { return }
			self.syncScheduled = false
			self.sync()
		}
	}

	private func sync() {
		guard !released else { return }
		let playing = core.playWhenReady
		if playing != wasPlaying {
			pausedAt = playing ? nil : ProcessInfo.processInfo.systemUptime
			wasPlaying = playing
		} else if !playing, pausedAt == nil, core.trackId != nil {
			// Loaded paused: paused from then on, so a play long after is asked of the app like any other.
			pausedAt = ProcessInfo.processInfo.systemUptime
		}
		if playing { startClock() } else { stopClock() }

		publish()
		let trackId = core.trackId
		let metadata: (String, String?, String?, String?, [String: String]?)?
		if metadataPending || trackId != publishedTrackId, let trackId {
			if let override = nowPlayingOverride, override.trackId == trackId {
				metadata = (override.title, override.artist, override.album, override.artworkUrl, override.artworkHeaders)
			} else if let track = tracks[trackId] {
				metadata = (track.title, track.artist, track.album, track.artworkUrl, track.artworkHeaders)
			} else {
				metadata = nil
			}
		} else {
			metadata = nil
		}
		metadataPending = false
		publishedTrackId = trackId
		guard trackId != nil, core.state != .idle else { return }
		let position = core.positionSeconds
		let duration = core.durationSeconds
		let rate = core.rate
		DispatchQueue.main.async {
			if let metadata {
				MPVNowPlayingManager.shared.setMetadata(
					title: metadata.0, artist: metadata.1, albumTitle: metadata.2, artworkUrl: metadata.3, artworkHeaders: metadata.4
				)
			}
			MPVNowPlayingManager.shared.updatePlayback(position: position, duration: duration, isPlaying: playing, rate: rate)
		}
	}

	/// The native 1 s clock: it runs only while play is asked, so a pause wakes nothing.
	private func startClock() {
		guard clock == nil else { return }
		lastTickAt = ProcessInfo.processInfo.systemUptime
		let timer = DispatchSource.makeTimerSource(queue: queue)
		timer.schedule(deadline: .now() + Self.tickInterval, repeating: Self.tickInterval)
		timer.setEventHandler { [weak self] in
			guard let self else { return }
			let now = ProcessInfo.processInfo.systemUptime
			let elapsed = Int64(((now - self.lastTickAt) * 1000).rounded())
			self.lastTickAt = now
			self.core.onTick(elapsedMs: elapsed)
			self.publish()
		}
		clock = timer
		timer.resume()
	}

	private func stopClock() {
		clock?.cancel()
		clock = nil
	}

	private func pausedForMs() -> Int64 {
		guard let pausedAt else { return 0 }
		return Int64(((ProcessInfo.processInfo.systemUptime - pausedAt) * 1000).rounded())
	}

	/// Lock screen and Control Center: play, pause, toggle and the bar always; music gets next and previous,
	/// a book its two jumps, next and previous staying on for a headset. Only a load takes them from a video.
	private func setUpRemoteCommands(takingOver: Bool = true) {
		commandsReady = true
		let book = kind == "book"
		let back = skipBackSeconds
		let forward = skipForwardSeconds
		let purpose = sessionPurpose
		DispatchQueue.main.async { [weak self] in
			let manager = MPVNowPlayingManager.shared
			guard takingOver || manager.belongs(to: purpose) else { return }
			manager.cleanupRemoteCommands(for: purpose)
			manager.setSkipIntervals(forward: forward, backward: back)
			manager.setupRemoteCommands(
				for: purpose,
				playHandler: { self?.remote(.play) },
				pauseHandler: { self?.remote(.pause) },
				toggleHandler: { self?.remote(.toggle) },
				seekHandler: { self?.remote(.seek, value: $0) },
				skipForward: { self?.remote(.skipForward, value: $0) },
				skipBackward: { self?.remote(.skipBack, value: $0) },
				nextTrack: { self?.remote(.next) },
				previousTrack: { self?.remote(.previous) },
				skips: book
			)
		}
	}

	private func remote(_ command: RemoteCommand, value: Double? = nil) {
		queue.async { [weak self] in
			guard let self, !self.released else { return }
			self.core.remote(command, value: value, pausedForMs: self.pausedForMs())
		}
	}

	/// A call or another app takes the sound; unplugged headphones pause for good.
	private func observeAudioSession() {
		let center = NotificationCenter.default
		sessionObservers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] note in
			guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
			      let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
			let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init)
			self?.perform { core in
				switch type {
				case .began: core.interruption(began: true)
				case .ended: core.interruption(began: false, shouldResume: options?.contains(.shouldResume) == true)
				@unknown default: break
				}
			}
		})
		sessionObservers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil) { [weak self] note in
			guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
			      AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
			self?.perform { core in core.interruption(began: true) }
		})
	}

	// MARK: - libmpv helpers

	@discardableResult
	private func command(_ handle: OpaquePointer, _ args: [String]) -> Int32 {
		var strings = args.map { strdup($0) } + [nil]
		defer { strings.forEach { free($0) } }
		return strings.withUnsafeMutableBufferPointer { buffer in
			buffer.baseAddress!.withMemoryRebound(to: UnsafePointer<CChar>?.self, capacity: buffer.count) { mpv_command(handle, $0) }
		}
	}

	private func setProperty(_ handle: OpaquePointer, _ name: String, _ value: String) {
		let status = mpv_set_property_string(handle, name, value)
		// The header list holds the token: named without its value.
		if status < 0 { Logger.shared.log("Audio: failed to set \(name) (\(status))", type: "Warn") }
	}

	private func double(_ handle: OpaquePointer, _ name: String) -> Double? {
		var value = 0.0
		return mpv_get_property(handle, name, MPV_FORMAT_DOUBLE, &value) >= 0 ? value : nil
	}

	private func int64(_ handle: OpaquePointer, _ name: String) -> Int64? {
		var value: Int64 = 0
		return mpv_get_property(handle, name, MPV_FORMAT_INT64, &value) >= 0 ? value : nil
	}

	private func string(_ handle: OpaquePointer, _ name: String) -> String? {
		guard let pointer = mpv_get_property_string(handle, name) else { return nil }
		defer { mpv_free(pointer) }
		return String(cString: pointer)
	}

	private static func quitAndDrain(_ handle: OpaquePointer) {
		"quit".withCString { quit in
			var args: [UnsafePointer<CChar>?] = [quit, nil]
			args.withUnsafeMutableBufferPointer { _ = mpv_command(handle, $0.baseAddress) }
		}
		var drained = 0
		while drained < 100, let event = mpv_wait_event(handle, 0.1)?.pointee {
			if event.event_id == MPV_EVENT_NONE || event.event_id == MPV_EVENT_SHUTDOWN { break }
			drained += 1
		}
	}
}
