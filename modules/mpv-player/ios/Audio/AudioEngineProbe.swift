#if DEBUG && !os(tvOS)
import Foundation

// The device proof of the audio engine, in debug builds only (e2e/README.md, "Audio engine probe"): launch
// arguments hand it two tracks, it runs a fixed script on an engine of its own and logs what the engine did
// under the type AudioEngineProbe. Nothing it logs carries a URL or a header: the token rides on them. The
// Android twin is android/src/debug/.../audio/AudioEngineProbe.kt.

/// The script: track 1 from 20 s before its end, track 2 armed as next; after the advance, pause at 5 s,
/// play at 8 s, seek to 30 s at 12 s, seek to 5 s before the end at 16 s; after the end, play (from the
/// start), then stop once it played `playSeconds`. The whole run plays at `rate`, set by the first load.
final class AudioEngineProbe {
	static let launchArgument = "AudioEngineProbe"
	static let url1Argument = "AudioEngineProbeUrl1"
	static let url2Argument = "AudioEngineProbeUrl2"
	static let headerArgument = "AudioEngineProbeHeader"
	static let playSecondsArgument = "AudioEngineProbePlaySeconds"
	static let rateArgument = "AudioEngineProbeRate"

	private static let leadSeconds = 20.0
	private static let cpuEvery: TimeInterval = 10
	private static let advanceWindow: TimeInterval = 5
	private static let defaultPlaySeconds = 6.0

	private static var current: AudioEngineProbe?

	// Every field below is touched on the main queue only: the engine's hooks hop there first.
	private var engine: AudioEngine!
	private let track1: AudioTrack
	private let track2: AudioTrack
	private let playSeconds: Double
	private let rate: Double
	private var duration1 = 0.0
	private var duration2 = 0.0
	private var started = false
	private var restarted = false
	private var awaitingReplay = false

	// The gap: the last position of track 1 and when it came, then the first of track 2 after the advance.
	private var lastPositionAt: TimeInterval = 0
	private var advancedFrom: (position: Double, at: TimeInterval)?
	private var advancedAt: TimeInterval = 0
	private var aoOpened = false

	private var cpuTimer: Timer?
	private var cpuAt: TimeInterval = 0
	private var wallAt: TimeInterval = 0

	private init(track1: AudioTrack, track2: AudioTrack, playSeconds: Double, rate: Double) {
		self.track1 = track1
		self.track2 = track2
		self.playSeconds = playSeconds
		self.rate = rate
	}

	/// Armed from the launch arguments; one run at a time.
	static func armFromLaunchArguments() {
		let defaults = UserDefaults.standard
		guard defaults.bool(forKey: launchArgument) else { return }
		DispatchQueue.main.async {
			guard current == nil else {
				log("already running")
				return
			}
			guard let url1 = defaults.string(forKey: url1Argument), !url1.isEmpty,
			      let url2 = defaults.string(forKey: url2Argument), !url2.isEmpty else {
				log("needs the \(url1Argument) and \(url2Argument) arguments")
				return
			}
			var headers: [String: String] = [:]
			if let header = defaults.string(forKey: headerArgument), let split = header.range(of: ": ") {
				headers[String(header[..<split.lowerBound])] = String(header[split.upperBound...])
			}
			let seconds = defaults.double(forKey: playSecondsArgument)
			let rate = defaults.double(forKey: rateArgument)
			let probe = AudioEngineProbe(
				track1: AudioTrack(id: "probe-1", url: url1, headers: headers, title: "Probe track 1"),
				track2: AudioTrack(id: "probe-2", url: url2, headers: headers, title: "Probe track 2"),
				playSeconds: seconds > 0 ? seconds : defaultPlaySeconds,
				rate: rate > 0 ? rate : 1
			)
			current = probe
			log("armed, playSeconds=\(format(probe.playSeconds)) rate=\(format(probe.rate))")
			probe.start()
		}
	}

	private func start() {
		engine = AudioEngine { [weak self] event in DispatchQueue.main.async { self?.onEvent(event) } }
		engine.debugPositions = { [weak self] position in
			// Read when mpv gives the position: a wait for the main thread would count as a gap.
			let at = ProcessInfo.processInfo.systemUptime
			DispatchQueue.main.async { self?.onPosition(position, at: at) }
		}
		engine.debugLog = { [weak self] module, text in
			// mpv says so when it opens an audio output: between two tracks, a reopen is a gap.
			guard text.hasPrefix("AO: [") else { return }
			DispatchQueue.main.async {
				self?.aoOpened = true
				Self.log("mpv[\(module)] \(text)")
			}
		}
		engine.setRemoteControls(kind: "music", skipBackSeconds: 10, skipForwardSeconds: 30, askPlayAfterPausedMs: nil)
		cpuTick()
		cpuTimer = Timer.scheduledTimer(withTimeInterval: Self.cpuEvery, repeats: true) { [weak self] _ in self?.cpuTick() }
		// Paused at 0 until the duration is known, then 20 s before the end.
		let track1 = track1
		let rate = rate
		engine.perform { $0.load(track1, startSeconds: 0, play: false, rate: rate) }
	}

	private func onEvent(_ event: AudioEvent) {
		switch event {
		case let .state(trackId, state, _, position, duration, _):
			Self.log("state \(state.rawValue) \(Self.format(position))")
			if !started, trackId == track1.id, duration > 0, state == .paused {
				started = true
				duration1 = duration
				let track2 = track2
				step("start-20s") { core in
					core.seekTo(max(0, duration - Self.leadSeconds))
					core.setNext(track2)
					core.play()
				}
			}
			if trackId == track2.id, duration > 0 { duration2 = duration }
			// From here, not from the ask: a reload slower than playSeconds would be stopped before a sound.
			if awaitingReplay, state == .playing {
				awaitingReplay = false
				at(playSeconds) { self.stopAndFinish() }
			}
		case let .progress(_, position, _):
			Self.log("state playing \(Self.format(position))")
		case let .seeked(_, position, cause):
			Self.log("seeked \(Self.format(position)) cause=\(cause.rawValue)")
		case let .advanced(_, fromPosition, _):
			advancedFrom = (fromPosition, lastPositionAt)
			advancedAt = ProcessInfo.processInfo.systemUptime
			aoOpened = false
			at(5) { self.step("pause") { $0.pause() } }
			at(8) { self.step("play") { $0.play() } }
			at(12) { self.step("seek-30") { $0.seekTo(30) } }
			at(16) {
				let target = max(0, self.duration2 - 5)
				self.step("seek-end-5s") { $0.seekTo(target) }
			}
		case let .ended(_, position):
			Self.log("ended \(Self.format(position))")
			guard !restarted else { return }
			restarted = true
			at(2) {
				self.awaitingReplay = true
				self.step("play-after-end") { $0.play() }
			}
		case let .remoteRequest(request, _):
			Self.log("remote \(request)")
		case let .sleepTimer(reason, _):
			Self.log("sleepTimer \(reason)")
		case let .error(_, message, _):
			Self.log("error \(message)")
			if awaitingReplay {
				awaitingReplay = false
				stopAndFinish()
			}
		}
	}

	private func onPosition(_ position: Double, at now: TimeInterval) {
		if let from = advancedFrom, isTrack2(), position > 0 {
			advancedFrom = nil
			// Wall time between the last position of track 1 and the first of track 2, less the audio both
			// positions say was played in between: what is left is silence (or overlap, below 0).
			let played = (duration1 - from.position + position) * 1000 / rate
			let gap = (now - from.at) * 1000 - played
			Self.log("advanced gapMs=\(Int(gap)) aoReinit=\(aoOpened ? "yes" : "no")")
		}
		lastPositionAt = now
	}

	private func isTrack2() -> Bool {
		(engine.snapshot()?["trackId"] as? String) == track2.id
			|| ProcessInfo.processInfo.systemUptime - advancedAt < Self.advanceWindow
	}

	private func cpuTick() {
		let cpu = Self.processCpuSeconds()
		let wall = ProcessInfo.processInfo.systemUptime
		if wallAt > 0 { Self.log("cpu \(Self.format(100 * (cpu - cpuAt) / (wall - wallAt)))") }
		cpuAt = cpu
		wallAt = wall
	}

	private func step(_ name: String, _ work: @escaping (AudioCore) -> Void) {
		Self.log("step \(name)")
		engine.perform(work)
	}

	private func at(_ seconds: TimeInterval, _ work: @escaping () -> Void) {
		DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
	}

	private func stopAndFinish() {
		step("stop") { $0.stop() }
		at(1) { self.finish() }
	}

	private func finish() {
		cpuTimer?.invalidate()
		cpuTimer = nil
		Self.log("done")
		engine.release()
		Self.current = nil
	}

	/// User and system time of the whole process, in seconds.
	private static func processCpuSeconds() -> Double {
		var usage = rusage()
		getrusage(RUSAGE_SELF, &usage)
		func seconds(_ time: timeval) -> Double { Double(time.tv_sec) + Double(time.tv_usec) / 1_000_000 }
		return seconds(usage.ru_utime) + seconds(usage.ru_stime)
	}

	private static func format(_ value: Double) -> String { String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), value) }

	private static func log(_ line: String) { Logger.shared.log(line, type: "AudioEngineProbe") }
}
#endif
