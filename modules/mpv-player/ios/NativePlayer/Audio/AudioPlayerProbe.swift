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
/// neither shuffle nor sleep, `-AudioPlayerProbeReconnecting YES`, that TV's session coming back,
/// `-AudioPlayerProbeTitle <title>` and `-AudioPlayerProbeDelay <ms>`, how late the answers come. Android:
/// AudioPlayerProbe.kt.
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
			reconnecting: defaults.bool(forKey: "AudioPlayerProbeReconnecting"),
			title: defaults.string(forKey: "AudioPlayerProbeTitle")
		)
		let session = AudioPlayerSession(
			emit: { name, body in
				if name == "onDismiss" { log("dismissed: \(body["reason"] ?? "-")") }
				if name == "onTechnicalInfoRequested" || name == "onTechnicalInfoClosed" {
					log(name)
					answer(music, delayMs) { music.technicalInfo = name == "onTechnicalInfoRequested" }
				}
				guard name == "onAudioPlayerAction" else { return }
				let said = ["type", "positionSec", "rate", "id", "list"].compactMap { body[$0].map { "\($0)" } }
				log("action \(said.joined(separator: " "))")
				answer(music, delayMs) { music.apply(body) }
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
	private static func answer(_ music: ProbeMusic, _ delayMs: Double, _ change: @escaping () -> Void) {
		let asked = current
		_ = mainQueueSchedule(delayMs) {
			guard let asked, asked === current else { return }
			change()
			_ = asked.update(config: music.config())
			log("published \(music.position), \(music.playing ? "playing" : "paused")")
		}
	}

	private static func tick(_ session: AudioPlayerSession, _ music: ProbeMusic) {
		cancelClock = mainQueueSchedule(clockMs) {
			let track = music.track
			let timed = music.tickTimer()
			let moved = music.tick()
			if timed || music.track != track {
				_ = session.update(config: music.config())
			} else if moved {
				session.updatePosition(positionSec: music.position, durationSec: ProbeMusic.durationSec)
			}
			tick(session, music)
		}
	}
}

/// The app's audio session, made up: three tracks on a clock of one second.
private final class ProbeMusic {
	static let durationSec: Double = 240
	private static let tracks = 3
	private static let sleepMinutes = [5, 10, 15, 30, 45, 60, 90]
	/// The one length it runs; the others only write their line in the log.
	private static let runningMinutes = 30

	let output: String?
	private let reconnecting: Bool
	private let artwork: String?
	private let tint: String?
	private let title: String?
	private(set) var track = 0
	private(set) var position: Double = 0
	private(set) var playing = false
	private var shuffled = false
	private var repeatMode = AudioRepeat.off
	private var favorite = false
	/// What is left of the sleep timer, in seconds; nil when it is off.
	private var timer: Int?
	/// The panel is open: its lines go out with the config.
	var technicalInfo = false

	init(artwork: String?, tint: String?, output: String?, reconnecting: Bool, title: String?) {
		self.artwork = artwork
		self.tint = tint
		self.output = output
		self.reconnecting = reconnecting
		self.title = title
	}

	/// One second later; false when nothing moved.
	func tick() -> Bool {
		guard playing else { return false }
		position += 1
		if position >= Self.durationSec { go(to: track + 1) }
		return true
	}

	/// One second less of the sleep timer, paused or not: the bench reads it without starting a track. False when off.
	func tickTimer() -> Bool {
		guard let left = timer else { return false }
		timer = left > 1 ? left - 1 : nil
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
		case "menu":
			switch action["id"] as? String {
			case "sleep.\(Self.runningMinutes)": timer = Self.runningMinutes * 60
			case "sleep.off": timer = nil
			default: break
			}
		default: break
		}
	}

	private func go(to index: Int) {
		track = min(max(index, 0), Self.tracks - 1)
		position = 0
	}

	private func line(
		_ group: AudioMenuGroup, _ id: String, _ label: String, icon: String? = nil, checked: Bool = false
	) -> AudioPlayerMenuLineRecord {
		let line = AudioPlayerMenuLineRecord()
		line.id = id
		line.group = group.rawValue
		line.label = label
		line.icon = icon
		line.checked = checked
		return line
	}

	/// The sleep timer's lines, and four of More: one with an icon, one checked, one greyed, one red under a separator.
	private func menu() -> [AudioPlayerMenuLineRecord] {
		let title = line(.sleepTimer, "sleep.title", "Sleep")
		title.role = "title"
		let greyed = line(.more, "addToPlaylist", "Add to playlist", icon: "addToPlaylist")
		greyed.enabled = false
		let red = line(.more, "delete", "Delete download", icon: "delete")
		red.destructive = true
		red.separatorBefore = true
		return [title, line(.sleepTimer, "sleep.off", "Off", checked: timer == nil)]
			+ Self.sleepMinutes.map {
				line(.sleepTimer, "sleep.\($0)", "\($0) minutes", checked: timer != nil && $0 == Self.runningMinutes)
			}
			+ [
				line(.sleepTimer, "sleep.end", "End of track"),
				line(.more, "playNext", "Play next", icon: "playNext"),
				line(.more, "downloaded", "Downloaded", icon: "downloaded", checked: true), greyed, red,
			]
	}

	private func technicalLines() -> [RemoteTechnicalLineRecord] {
		[("Audio codec", "AAC"), ("Bitrate", "62.81 Kbps"), ("Play method", "Direct Play")].map {
			let line = RemoteTechnicalLineRecord()
			line.label = $0.0
			line.value = $0.1
			return line
		}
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
		config.sleepTimerLabel = timer.map { String(format: "%d:%02d", $0 / 60, $0 % 60) }
		config.outputName = output
		config.reconnecting = reconnecting
		config.menu = menu()
		config.technicalLines = technicalInfo ? technicalLines() : nil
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
