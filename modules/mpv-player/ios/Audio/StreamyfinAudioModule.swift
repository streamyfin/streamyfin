import ExpoModulesCore

internal final class InvalidMillisecondsException: GenericException<Double>, @unchecked Sendable {
	override var reason: String {
		"\(param) is not a number of milliseconds"
	}
}

/// The audio engine as JS sees it (`StreamyfinAudio`, modules/mpv-player/src/audio). The engine is made at the
/// first call and released with the module; on tvOS the module answers unavailable and makes nothing. Not
/// `AudioModule`: expo-audio exports a class of that name, and the generated module provider sees both.
public class StreamyfinAudioModule: Module {
	private var engine: AudioEngine?
	private let engineLock = NSLock()

	private func makeEngine() -> AudioEngine? {
		#if os(tvOS)
		return nil
		#else
		engineLock.lock()
		defer { engineLock.unlock() }
		if let engine { return engine }
		let made = AudioEngine { [weak self] event in self?.send(event) }
		engine = made
		return made
		#endif
	}

	private func perform(_ work: @escaping (AudioCore) -> Void) {
		makeEngine()?.perform(work)
	}

	public func definition() -> ModuleDefinition {
		Name("StreamyfinAudio")

		Events(
			"onAudioState", "onAudioProgress", "onAudioSeeked", "onAudioAdvanced", "onAudioEnded",
			"onAudioRemoteRequest", "onAudioSleepTimer", "onAudioError"
		)

		#if DEBUG && !os(tvOS)
		// The device proof of the engine, armed by `-AudioEngineProbe YES` at launch (e2e/README.md).
		OnCreate { AudioEngineProbe.armFromLaunchArguments() }
		#endif

		OnDestroy {
			self.engineLock.lock()
			self.engine?.release()
			self.engine = nil
			self.engineLock.unlock()
		}

		Function("isAvailable") { () -> Bool in
			#if os(tvOS)
			return false
			#else
			return true
			#endif
		}

		AsyncFunction("load") { (track: [String: Any], options: [String: Any]) in
			let parsed = Self.track(track)
			let start = (options["startSeconds"] as? NSNumber)?.doubleValue ?? 0
			let play = (options["play"] as? Bool) ?? true
			let rate = (options["rate"] as? NSNumber)?.doubleValue ?? 1
			self.perform { $0.load(parsed, startSeconds: start, play: play, rate: rate) }
		}

		AsyncFunction("setNext") { (track: [String: Any]?) in
			let parsed = track.map(Self.track)
			self.perform { $0.setNext(parsed) }
		}

		AsyncFunction("play") { self.perform { $0.play() } }

		AsyncFunction("pause") { self.perform { $0.pause() } }

		AsyncFunction("seekTo") { (seconds: Double) in self.perform { $0.seekTo(seconds) } }

		AsyncFunction("setRate") { (rate: Double) in self.perform { $0.setRate(rate) } }

		AsyncFunction("setVolume") { (volume: Double) in self.perform { $0.setVolume(volume) } }

		AsyncFunction("setStopAt") { (seconds: Double?) in self.perform { $0.setStopAt(seconds) } }

		AsyncFunction("setSleepTimer") { (durationMs: Double?, fadeMs: Double) in
			let duration = try durationMs.map(Self.milliseconds)
			let fade = try Self.milliseconds(fadeMs)
			self.perform { $0.setSleepTimer(durationMs: duration, fadeMs: fade) }
		}

		AsyncFunction("setRemoteControls") { (controls: [String: Any]) in
			self.makeEngine()?.setRemoteControls(
				kind: controls["kind"] as? String ?? "music",
				skipBackSeconds: (controls["skipBackSeconds"] as? NSNumber)?.doubleValue ?? 15,
				skipForwardSeconds: (controls["skipForwardSeconds"] as? NSNumber)?.doubleValue ?? 15,
				askPlayAfterPausedMs: (controls["askPlayAfterPausedMs"] as? NSNumber)?.intValue
			)
		}

		AsyncFunction("setNowPlaying") { (info: [String: Any]) in
			self.makeEngine()?.setNowPlaying(
				title: info["title"] as? String ?? "",
				artist: info["artist"] as? String,
				album: info["album"] as? String,
				artworkUrl: info["artworkUrl"] as? String,
				artworkHeaders: info["artworkHeaders"] as? [String: String]
			)
		}

		AsyncFunction("stop") { self.perform { $0.stop() } }

		// Never makes the engine: nothing loaded yet reads as null.
		Function("getSnapshot") { () -> [String: Any]? in
			self.engineLock.lock()
			defer { self.engineLock.unlock() }
			return self.engine?.snapshot()
		}
	}

	/// Int64(_:) traps on a number it cannot hold (NaN, infinite, beyond Int64): refused here, not on the engine queue.
	private static func milliseconds(_ value: Double) throws -> Int64 {
		guard let ms = Int64(exactly: value.rounded(.towardZero)) else { throw InvalidMillisecondsException(value) }
		return ms
	}

	private static func track(_ raw: [String: Any]) -> AudioTrack {
		AudioTrack(
			id: raw["id"] as? String ?? "",
			url: raw["url"] as? String ?? "",
			headers: raw["headers"] as? [String: String] ?? [:],
			title: raw["title"] as? String ?? "",
			artist: raw["artist"] as? String,
			album: raw["album"] as? String,
			artworkUrl: raw["artworkUrl"] as? String,
			artworkHeaders: raw["artworkHeaders"] as? [String: String],
			durationSeconds: (raw["durationSeconds"] as? NSNumber)?.doubleValue,
			volume: (raw["volume"] as? NSNumber)?.doubleValue ?? 1,
			fastSeek: raw["fastSeek"] as? Bool ?? false
		)
	}

	private func send(_ event: AudioEvent) {
		func value(_ optional: String?) -> Any { optional ?? NSNull() }
		switch event {
		case let .state(trackId, state, playWhenReady, position, duration, cause):
			sendEvent("onAudioState", [
				"trackId": value(trackId), "state": state.rawValue, "playWhenReady": playWhenReady,
				"positionSeconds": position, "durationSeconds": duration, "cause": cause.rawValue,
			])
		case let .progress(trackId, position, duration):
			sendEvent("onAudioProgress", ["trackId": trackId, "positionSeconds": position, "durationSeconds": duration])
		case let .seeked(trackId, position, cause):
			sendEvent("onAudioSeeked", ["trackId": trackId, "positionSeconds": position, "cause": cause.rawValue])
		case let .advanced(from, fromPosition, to):
			sendEvent("onAudioAdvanced", ["fromTrackId": from, "fromPositionSeconds": fromPosition, "toTrackId": to])
		case let .ended(trackId, position):
			sendEvent("onAudioEnded", ["trackId": trackId, "positionSeconds": position])
		case let .remoteRequest(request, position):
			sendEvent("onAudioRemoteRequest", ["request": request, "positionSeconds": position])
		case let .sleepTimer(reason, position):
			sendEvent("onAudioSleepTimer", ["reason": reason, "positionSeconds": position])
		case let .error(trackId, message, position):
			sendEvent("onAudioError", ["trackId": value(trackId), "message": message, "positionSeconds": position])
		}
	}
}
