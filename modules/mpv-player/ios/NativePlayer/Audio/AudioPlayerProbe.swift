#if DEBUG && os(iOS) && !targetEnvironment(macCatalyst)
import Foundation

/// The device proof of the audio screen, in debug builds only: `-AudioPlayerProbe YES` at launch arms it, and each
/// `expo.modules.mpvplayer.AUDIO_PLAYER_PROBE` Darwin notification then opens the screen on three made up tracks, with
/// no audio session and no TV. On a simulator:
/// `xcrun simctl spawn <udid> notifyutil -p expo.modules.mpvplayer.AUDIO_PLAYER_PROBE`. The probe stands for the
/// session: it logs each action, then answers it. Not presented at launch, for RemotePlayerProbe's reason, and around
/// the module as it is. Its lines go through Logger under [AudioPlayerProbe], in `tmp/logs.txt` of the app's container.
/// At launch too, as Android's extras: `-AudioPlayerProbeArtwork <url>` (a `file://` one too),
/// `-AudioPlayerProbeTint '#top,#bottom,#accent'`, `-AudioPlayerProbeOutput <TV name>`, which plays the queue and can
/// neither shuffle nor sleep, `-AudioPlayerProbeTitle <title>` and `-AudioPlayerProbeDelay <ms>`, how late the answers
/// come. Android: AudioPlayerProbe.kt.
enum AudioPlayerProbe {
	static let launchArgument = "AudioPlayerProbe"
	static let notification = "expo.modules.mpvplayer.AUDIO_PLAYER_PROBE"
	private static let clockMs: Double = 1_000
	private static var current: AudioPlayerSession?
	private static var cancelClock: (() -> Void)?
	private static let log: (String) -> Void = { Logger.shared.log($0, type: "AudioPlayerProbe") }

	static func arm() {
		CFNotificationCenterAddObserver(
			CFNotificationCenterGetDarwinNotifyCenter(), nil,
			{ _, _, _, _, _ in DispatchQueue.main.async { AudioPlayerProbe.run() } },
			notification as CFString, nil, .deliverImmediately
		)
		log("armed")
	}

	/// One screen at a time: a notification while one is up does nothing.
	static func run() {
		if current != nil { return log("already presented") }
		let defaults = UserDefaults.standard
		let delayMs = defaults.double(forKey: "AudioPlayerProbeDelay")
		let music = ProbeMusic(
			artwork: defaults.string(forKey: "AudioPlayerProbeArtwork"),
			tint: defaults.string(forKey: "AudioPlayerProbeTint"),
			output: defaults.string(forKey: "AudioPlayerProbeOutput"),
			title: defaults.string(forKey: "AudioPlayerProbeTitle")
		)
		let session = AudioPlayerSession(
			emit: { name, body in
				if name == "onDismiss" { log("dismissed: \(body["reason"] ?? "-")") }
				guard name == "onAudioPlayerAction" else { return }
				let said = ["type", "positionSec", "rate", "id", "list"].compactMap { body[$0].map { "\($0)" } }
				log("action \(said.joined(separator: " "))")
				answer(body, music, delayMs)
			},
			onTornDown: {
				cancelClock?()
				cancelClock = nil
				current = nil
			}
		)
		current = session
		do {
			try session.present(config: music.config()) {
				log("presented on \(music.output ?? "this device")")
			}
		} catch {
			session.teardownImmediately()
			return log("failed: \(error.localizedDescription)")
		}
		tick(session, music)
	}

	/// Later, even with no delay, as JS answers.
	private static func answer(_ action: [String: Any], _ music: ProbeMusic, _ delayMs: Double) {
		let asked = current
		_ = mainQueueSchedule(delayMs) {
			guard let asked, asked === current else { return }
			music.apply(action)
			_ = asked.update(config: music.config())
			log("published \(music.position), \(music.playing ? "playing" : "paused")")
		}
	}

	private static func tick(_ session: AudioPlayerSession, _ music: ProbeMusic) {
		cancelClock = mainQueueSchedule(clockMs) {
			let track = music.track
			if music.tick() {
				if music.track == track {
					session.updatePosition(positionSec: music.position, durationSec: ProbeMusic.durationSec)
				} else {
					_ = session.update(config: music.config())
				}
			}
			tick(session, music)
		}
	}
}

/// The app's audio session, made up: three tracks on a clock of one second.
private final class ProbeMusic {
	static let durationSec: Double = 240
	private static let tracks = 3
	private static let timerLabel = "12:40"

	let output: String?
	private let artwork: String?
	private let tint: String?
	private let title: String?
	private(set) var track = 0
	private(set) var position: Double = 0
	private(set) var playing = false
	private var shuffled = false
	private var repeatMode = AudioRepeat.off
	private var favorite = false
	private var timer: String?

	init(artwork: String?, tint: String?, output: String?, title: String?) {
		self.artwork = artwork
		self.tint = tint
		self.output = output
		self.title = title
	}

	/// One second later; false when nothing moved.
	func tick() -> Bool {
		guard playing else { return false }
		position += 1
		if position >= Self.durationSec { go(to: track + 1) }
		return true
	}

	func apply(_ action: [String: Any]) {
		switch action["type"] as? String {
		case "play": playing = true
		case "pause": playing = false
		case "seek": position = action["positionSec"] as? Double ?? position
		case "next": go(to: track + 1)
		case "previous": go(to: track - 1)
		case "shuffle": shuffled.toggle()
		case "repeat":
			switch repeatMode {
			case .off: repeatMode = .all
			case .all: repeatMode = .one
			case .one: repeatMode = .off
			}
		case "favorite": favorite.toggle()
		case "menu" where action["id"] as? String == "sleepTimer": timer = timer == nil ? Self.timerLabel : nil
		default: break
		}
	}

	private func go(to index: Int) {
		track = min(max(index, 0), Self.tracks - 1)
		position = 0
	}

	func config() -> AudioPlayerConfigRecord {
		let metadata = MetadataRecord()
		metadata.itemId = "probe-\(track + 1)"
		metadata.title = title ?? "Bench track \(track + 1)"
		metadata.subtitle = "Bench artist"
		metadata.artworkUri = artwork
		metadata.artworkAspectRatio = 1
		let offers = AudioPlayerCapabilitiesRecord()
		offers.shuffle = true
		offers.shuffleEnabled = output == nil
		offers.repeatMode = true
		offers.favorite = true
		offers.queue = true
		offers.queueEdit = output == nil
		offers.sleepTimer = output == nil
		offers.showsPreviousNext = true
		offers.canGoNext = track < Self.tracks - 1
		let config = AudioPlayerConfigRecord()
		config.metadata = metadata
		config.playing = playing
		config.positionSec = position
		config.durationSec = Self.durationSec
		config.capabilities = offers
		config.shuffled = shuffled
		config.repeatMode = repeatMode.rawValue
		config.favorite = favorite
		config.sleepTimerLabel = timer
		config.outputName = output
		if let parts = tint?.split(separator: ","), parts.count == 3 {
			let colors = RemoteTintRecord()
			colors.top = String(parts[0])
			colors.bottom = String(parts[1])
			colors.accent = String(parts[2])
			config.tint = colors
		}
		return config
	}
}
#endif
