import Foundation

// Replays the shared audio engine vectors (e2e/fixtures/audio-engine, passed as the first argument)
// against the Swift audio core. The Kotlin twin replays the same files (AudioCoreVectorsTest.kt); see
// their README before changing a case.
@main
enum AudioCoreTests {
	static var failures: [String] = []

	final class RecordingPort: AudioPlayerPort {
		var calls: [String] = []
		func load(track: AudioTrack, startSeconds: Double, paused: Bool) {
			calls.append("load \(track.id) \(num(startSeconds)) \(paused ? "paused" : "playing")")
		}
		func setNext(track: AudioTrack?) { calls.append("next \(track?.id ?? "-")") }
		func setPaused(_ paused: Bool) { calls.append("paused \(paused)") }
		func seek(seconds: Double) { calls.append("seek \(num(seconds))") }
		func setSpeed(rate: Double) { calls.append("speed \(num(rate))") }
		func setVolume(_ volume: Double) { calls.append("volume \(num(volume))") }
		func stop() { calls.append("stop") }
	}

	/// Whole numbers print without a decimal point, as in the vectors' port strings.
	static func num(_ value: Double) -> String {
		value == value.rounded() && abs(value) < 1e15 ? String(Int64(value)) : String(value)
	}

	static func double(_ raw: [String: Any], _ key: String) -> Double? { (raw[key] as? NSNumber)?.doubleValue }
	static func int64(_ raw: [String: Any], _ key: String) -> Int64? { (raw[key] as? NSNumber)?.int64Value }
	static func bool(_ raw: [String: Any], _ key: String) -> Bool? { (raw[key] as? NSNumber)?.boolValue }

	static func cause(_ step: [String: Any]) -> AudioCause {
		switch step["cause"] as? String {
		case "remote": return .remote
		case "interruption": return .interruption
		default: return .app
		}
	}

	static func remoteCommand(_ name: String) -> RemoteCommand {
		switch name {
		case "play": return .play
		case "pause": return .pause
		case "toggle": return .toggle
		case "next": return .next
		case "previous": return .previous
		case "seek": return .seek
		case "skipForward": return .skipForward
		case "skipBack": return .skipBack
		default: fatalError("unknown remote command \(name)")
		}
	}

	static func run(_ core: AudioCore, _ tracks: [String: AudioTrack], _ step: [String: Any]) {
		func track(_ key: String) -> AudioTrack? {
			guard let id = step[key] as? String else { return nil }
			guard let track = tracks[id] else { fatalError("unknown track \(id)") }
			return track
		}
		if let call = step["call"] as? String {
			switch call {
			case "load":
				core.load(track("track")!, startSeconds: double(step, "start") ?? 0, play: bool(step, "play") ?? true, rate: double(step, "rate") ?? 1)
			case "setNext": core.setNext(track("track"))
			case "play": core.play(cause: cause(step))
			case "pause": core.pause(cause: cause(step))
			case "stop": core.stop(cause: cause(step))
			case "seekTo": core.seekTo(double(step, "seconds")!, cause: cause(step))
			case "seekBy": core.seekBy(double(step, "seconds")!, cause: cause(step))
			case "setRate": core.setRate(double(step, "rate")!)
			case "setVolume": core.setVolume(double(step, "volume")!)
			case "setStopAt": core.setStopAt(double(step, "seconds"))
			case "setSleepTimer": core.setSleepTimer(durationMs: int64(step, "durationMs"), fadeMs: int64(step, "fadeMs") ?? 0)
			case "setAskPlayAfterPausedMs": core.setAskPlayAfterPausedMs(int64(step, "ms"))
			case "remote":
				core.remote(remoteCommand(step["command"] as! String), value: double(step, "value"), pausedForMs: int64(step, "pausedForMs") ?? 0)
			case "interruption": core.interruption(began: bool(step, "began")!, shouldResume: bool(step, "shouldResume") ?? false)
			default: fatalError("unknown call \(call)")
			}
			return
		}
		let signal = step["signal"] as! String
		switch signal {
		case "fileStarted": core.onFileStarted(trackId: step["track"] as! String)
		case "fileLoaded": core.onFileLoaded(trackId: step["track"] as! String, durationSeconds: double(step, "duration")!)
		case "position": core.onPosition(double(step, "seconds")!)
		case "buffering": core.onBuffering(bool(step, "on")!)
		case "seekDone": core.onSeekDone(arrived: bool(step, "arrived") ?? true, at: double(step, "at"))
		case "endFile": core.onEndFile(eof: bool(step, "eof")!, message: step["message"] as? String)
		case "idle": core.onIdle()
		case "tick": core.onTick(elapsedMs: int64(step, "ms")!)
		default: fatalError("unknown signal \(signal)")
		}
	}

	/// An event as the vectors spell it.
	static func fields(_ event: AudioEvent) -> [String: Any?] {
		switch event {
		case let .state(trackId, state, playWhenReady, position, duration, cause):
			return ["type": "state", "trackId": trackId, "state": state.rawValue, "playWhenReady": playWhenReady,
				"position": position, "duration": duration, "cause": cause.rawValue]
		case let .progress(trackId, position, duration):
			return ["type": "progress", "trackId": trackId, "position": position, "duration": duration]
		case let .seeked(trackId, position, cause):
			return ["type": "seeked", "trackId": trackId, "position": position, "cause": cause.rawValue]
		case let .advanced(from, fromPosition, to):
			return ["type": "advanced", "from": from, "fromPosition": fromPosition, "to": to]
		case let .ended(trackId, position):
			return ["type": "ended", "trackId": trackId, "position": position]
		case let .remoteRequest(request, position):
			return ["type": "remoteRequest", "request": request, "position": position]
		case let .sleepTimer(reason, position):
			return ["type": "sleepTimer", "reason": reason, "position": position]
		case let .error(trackId, message, position):
			return ["type": "error", "trackId": trackId, "message": message, "position": position]
		}
	}

	static func same(_ expected: Any, _ actual: Any??) -> Bool {
		let value: Any? = actual ?? nil
		if expected is NSNull { return value == nil }
		guard let value else { return false }
		if let e = expected as? NSNumber, !(value is Bool), let a = value as? Double {
			return abs(e.doubleValue - a) < 1e-9
		}
		if let e = expected as? NSNumber, let a = value as? Int64 { return e.int64Value == a }
		if let e = expected as? NSNumber, let a = value as? Bool { return e.boolValue == a }
		if let e = expected as? String, let a = value as? String { return e == a }
		return false
	}

	/// Only the fields an expected value names are compared.
	static func matches(_ expected: [String: Any], _ actual: [String: Any?]) -> Bool {
		expected.allSatisfy { key, value in same(value, actual[key]) }
	}

	static func check(_ testCase: [String: Any], _ tracks: [String: AudioTrack]) -> String? {
		var events: [AudioEvent] = []
		let port = RecordingPort()
		let core = AudioCore(port: port) { events.append($0) }
		let input = testCase["input"] as! [String: Any]
		for step in input["steps"] as! [[String: Any]] { run(core, tracks, step) }

		let expected = testCase["expected"] as! [String: Any]
		if let wanted = expected["events"] as? [[String: Any]] {
			let only = (expected["only"] as? [String]).map(Set.init)
			let actual = events.map(fields).filter { only == nil || only!.contains($0["type"] as! String) }
			let ok = wanted.count == actual.count && zip(wanted, actual).allSatisfy { matches($0, $1) }
			if !ok { return "events\n  expected: \(wanted)\n  actual:   \(actual)" }
		}
		if let wanted = expected["port"] as? [String], wanted != port.calls {
			return "port\n  expected: \(wanted)\n  actual:   \(port.calls)"
		}
		if let final = expected["final"] as? [String: Any] {
			let read: [String: Any?] = [
				"state": core.state.rawValue, "trackId": core.trackId, "nextTrackId": core.nextTrackId,
				"position": core.positionSeconds, "playWhenReady": core.playWhenReady,
				"sleepTimerRemainingMs": core.sleepTimerRemainingMs,
			]
			if !matches(final, read) { return "final\n  expected: \(final)\n  actual:   \(read)" }
		}
		return nil
	}

	static func replay(_ dir: URL, _ file: String) -> Int {
		let data = try! Data(contentsOf: dir.appendingPathComponent(file))
		let root = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
		var tracks: [String: AudioTrack] = [:]
		for raw in root["tracks"] as! [[String: Any]] {
			let id = raw["id"] as! String
			let from = raw["local"] as? Bool == true ? "file:///" : "https://server/"
			tracks[id] = AudioTrack(
				id: id, url: "\(from)\(id).flac", title: id,
				durationSeconds: double(raw, "durationSeconds"), volume: double(raw, "volume") ?? 1
			)
		}
		let cases = root["cases"] as! [[String: Any]]
		for testCase in cases {
			if let failure = check(testCase, tracks) { failures.append("\(file): \(testCase["name"] as! String): \(failure)") }
		}
		return cases.count
	}

	/// The engine is the core's port and owns the core: a core owning its port back would keep both alive
	/// once the module lets the engine go. Swift only, the Kotlin twin has no reference counting.
	static func checkPortNotOwned() -> String? {
		weak var gone: RecordingPort?
		var core: AudioCore?
		do {
			let port = RecordingPort()
			gone = port
			core = AudioCore(port: port) { _ in }
		}
		return withExtendedLifetime(core) { gone == nil ? nil : "the core keeps its port alive (a cycle with the engine)" }
	}

	static func main() {
		let dir = URL(fileURLWithPath: CommandLine.arguments[1])
		let core = replay(dir, "core.json")
		let sleep = replay(dir, "sleep-timer.json")
		if let failure = checkPortNotOwned() { failures.append("ownership: \(failure)") }
		if failures.isEmpty {
			print("PASS: audio core vectors (core.json: \(core) cases, sleep-timer.json: \(sleep) cases)")
		} else {
			failures.forEach { print("FAIL: \($0)") }
			exit(1)
		}
	}
}
