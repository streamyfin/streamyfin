import AVFoundation
import Foundation

/// Configuration for loading a video.
struct VideoLoadConfig {
	let url: URL
	/// The URL as JS asked for it. `url` is Foundation's parse of it, which can
	/// spell it differently (punycode hosts, percent encoding), so JS
	/// recognizes its own stream in onLoad only by this string.
	var requestedURL: String?
	var headers: [String: String]?
	var externalSubtitles: [String]?
	var startPosition: Double?
	var autoplay = true
	/// MPV subtitle track ID to select on start (1-based, -1 to disable, nil to use default)
	var initialSubtitleId: Int?
	/// MPV audio track ID to select on start (1-based, nil to use default)
	var initialAudioId: Int?
	var loop = false
	/// Cache/buffer settings
	var cacheEnabled: String?  // "auto", "yes", or "no"
	var cacheSeconds: Int?     // Seconds of video to buffer
	var demuxerMaxBytes: Int?  // Max cache size in MB
	var demuxerMaxBackBytes: Int?  // Max backward cache size in MB
	/// A Live TV channel: the stream starts where it is, no seek to its start.
	var isLive = false
}

/// HDR mode detected from video properties
enum HDRMode {
	case sdr
	case hdr10
	case dolbyVision
	case hlg
}

/// Engine → host callbacks, the same set for every engine. All callbacks arrive on
/// the main thread. Typed on the transport face: a remote engine reports the same
/// progress, pause and loading changes as a local decoder, with no layer behind them.
protocol PlayerEngineDelegate: AnyObject {
	func engine(_ engine: TransportEngine, didLoad config: VideoLoadConfig)
	func engine(_ engine: TransportEngine, didUpdateProgress position: Double, duration: Double, cacheSeconds: Double)
	func engine(_ engine: TransportEngine, didChangePause isPaused: Bool)
	func engine(_ engine: TransportEngine, didChangeLoading isLoading: Bool)
	func engine(_ engine: TransportEngine, didBecomeReadyToSeek ready: Bool)
	func engine(_ engine: TransportEngine, didBecomeTracksReady ready: Bool)
	/// AVKit starts opening the picture in picture window, `isRequested` for a start the app asked for (the player's
	/// button) rather than AVKit's own as the app leaves. "did start", or its failure, follows through
	/// didChangePictureInPicture.
	func engine(_ engine: TransportEngine, willStartPictureInPicture isRequested: Bool)
	func engine(_ engine: TransportEngine, didChangePictureInPicture isActive: Bool)
	func engine(_ engine: TransportEngine, didFailWithError message: String)
	func engine(_ engine: TransportEngine, didDetectHDRMode mode: HDRMode, fps: Double)
	func engineDidReachEnd(_ engine: TransportEngine)
	/// Seeks the engine receives from the system — lock screen, Control
	/// Center, PiP. A host that keeps its own position bookkeeping performs
	/// the seek itself so it is treated like every other seek; the engine only
	/// forwards the request.
	func engine(_ engine: TransportEngine, requestsSeekTo position: Double)
	func engine(_ engine: TransportEngine, requestsSeekBy offset: Double)
	func engine(_ engine: TransportEngine, requestsPlaying playing: Bool)
	/// The video is about to leave its picture in picture window for the player: a host that closed its screen
	/// meanwhile shows it again, then answers, false when it could not.
	func engine(_ engine: TransportEngine, needsScreen completion: @escaping (Bool) -> Void)
}

/// Hosts without position bookkeeping of their own let the engine seek, and one whose screen never leaves has it.
extension PlayerEngineDelegate {
	func engine(_ engine: TransportEngine, needsScreen completion: @escaping (Bool) -> Void) {
		completion(true)
	}
	func engine(_ engine: TransportEngine, willStartPictureInPicture isRequested: Bool) {}
	func engine(_ engine: TransportEngine, requestsPlaying playing: Bool) {
		if playing { engine.play() } else { engine.pause() }
	}
	func engine(_ engine: TransportEngine, requestsSeekTo position: Double) {
		engine.seekTo(position: position)
	}

	func engine(_ engine: TransportEngine, requestsSeekBy offset: Double) {
		engine.seekBy(offset: offset)
	}
}

/// The face of an engine every host talks to: playback, seeking, speed, tracks, state
/// and events. A local decoder and a remote target both carry it; what needs a screen
/// lives in `RenderingEngine`.
protocol TransportEngine: AnyObject {
	var delegate: PlayerEngineDelegate? { get set }
	var intendedPlayState: Bool { get }

	func start() throws
	func loadVideo(config: VideoLoadConfig, force: Bool)
	func play()
	func pause()
	func destroy()
	func shutdown()

	func seekTo(position: Double, exact: Bool)
	func seekBy(offset: Double)
	func requestSeek(to position: Double)
	func requestPlaying(_ playing: Bool)
	func requestSeek(by offset: Double)
	func setSpeed(speed: Double)
	/// False when the engine's target cannot change the playback rate: the chrome then offers none.
	var canChangeSpeed: Bool { get }
	func setMute(_ muted: Bool)
	func getSpeed() -> Double
	func isPaused() -> Bool
	func getCurrentPosition() -> Double
	func getDuration() -> Double
	func setNowPlayingMetadata(_ metadata: [String: String], artworkHeaders: [String: String]?)
	/// The skip buttons of the lock screen and Control Center, in seconds.
	func setSkipIntervals(forward: Double, backward: Double)

	func getSubtitleTracks(completion: @escaping ([[String: Any]]) -> Void)
	func setSubtitleTrack(_ trackId: Int)
	func disableSubtitles()
	func getCurrentSubtitleTrack(completion: @escaping (Int) -> Void)
	func addSubtitleFile(url: String, select: Bool)
	func getAudioTracks(completion: @escaping ([[String: Any]]) -> Void)
	func setAudioTrack(_ trackId: Int)
	func getCurrentAudioTrack(completion: @escaping (Int) -> Void)

	func setAudioDelay(_ seconds: Double)
	func setVolumeBoost(_ percent: Int)
	func setDialogueBoost(_ enabled: Bool)
	func setMonoDownmix(_ enabled: Bool)
}

/// The defaults the concrete engine used to carry as default arguments: a protocol
/// requirement cannot, so the hosts keep their short calls here.
extension TransportEngine {
	/// Every engine changes speed unless it says otherwise.
	var canChangeSpeed: Bool { true }
	func loadVideo(config: VideoLoadConfig) { loadVideo(config: config, force: false) }
	func seekTo(position: Double) { seekTo(position: position, exact: false) }
	func addSubtitleFile(url: String) { addSubtitleFile(url: url, select: true) }
	func setNowPlayingMetadata(_ metadata: [String: String]) { setNowPlayingMetadata(metadata, artworkHeaders: nil) }
}

enum PictureInPictureStart {
	case idle, starting, expired

	mutating func expire() {
		if self == .starting { self = .expired }
	}

	/// A late failure has already been handled by the timeout. A window
	/// that really opened still needs its screen and controls updated.
	mutating func finish(opened: Bool) -> Bool {
		defer { self = .idle }
		return opened || self != .expired
	}
}

/// The face of an engine that draws on this device: the display layer, picture in
/// picture, background playback, zoom, subtitle rendering and the technical readout.
/// A remote target has none of it, and the chrome in remote mode never asks for it.
protocol RenderingEngine: AnyObject {
	var displayLayer: AVSampleBufferDisplayLayer { get }
	/// The picture on screen, nil until a film's first and during a seek. Never to be written to.
	var latestFrame: CVPixelBuffer? { get }
	/// Another film is about to load in place: the picture on screen is not of what the player says it plays.
	func willLoadVideo()
	/// Off for a host that only shows a clip: the engine then takes no audio session and
	/// offers no lock screen controls nor automatic picture in picture.
	var backgroundPlayback: Bool { get set }
	var pictureInPictureStopIsRestore: Bool { get }
	var isPictureInPictureStopping: Bool { get }
	var isPictureInPictureStarting: Bool { get }

	func syncSubtitleLayerFrame()
	func setPictureInPictureAutoStartEnabled(_ enabled: Bool)
	/// Whether picture in picture is possible at all: not while an external
	/// display shows the video.
	func setPictureInPictureAvailable(_ available: Bool)
	func setPictureInPictureHostVisible(_ visible: Bool)
	func startPictureInPicture()
	func stopPictureInPicture()
	func isPictureInPictureSupported() -> Bool
	func isPictureInPictureActive() -> Bool
	#if os(iOS)
	func expirePictureInPictureStart()
	/// Out of the picture in picture window and back into the player, which stays open.
	func bringPlayerBackFromPictureInPicture()
	#endif

	func setSubtitlePosition(_ position: Int)
	func setSubtitleScale(_ scale: Double)
	func setSubtitleDelay(_ seconds: Double)
	func setSubtitleMarginY(_ margin: Int)
	func setSubtitleAlignX(_ alignment: String)
	func setSubtitleAlignY(_ alignment: String)
	func setSubtitleFontSize(_ size: Int)
	func setSubtitleStyle(config: [String: Any])
	func setSubtitleBackgroundColor(_ color: String)
	func setSubtitleBorderStyle(_ style: String)
	func setSubtitleAssOverride(_ mode: String)

	func setZoomedToFill(_ zoomed: Bool)
	func isZoomedToFill() -> Bool
	func getTechnicalInfo(completion: @escaping ([String: Any]) -> Void)
}

extension RenderingEngine {
	var latestFrame: CVPixelBuffer? { nil }
	func willLoadVideo() {}
}

/// The face of an engine that plays a list on a target: the current item, the next and
/// previous ones, what gets added, and the target's own volume. The local engine plays
/// one item at a time and keeps every default; the Cast engine fills them in.
protocol QueueEngine: AnyObject {
	/// The id of the item the target is on, nil while nothing is loaded or unknown.
	var currentItemId: String? { get }
	/// The target's volume, 0 to 1, nil when the target has no volume of its own.
	var targetVolume: Double? { get }
	func skipToNext()
	func skipToPrevious()
	func enqueue(itemIds: [String])
	func setTargetVolume(_ level: Double)
}

extension QueueEngine {
	var currentItemId: String? { nil }
	var targetVolume: Double? { nil }
	func skipToNext() {}
	func skipToPrevious() {}
	func enqueue(itemIds: [String]) {}
	func setTargetVolume(_ level: Double) {}
}

/// What the native chrome holds, whatever the engine. A remote engine has no screen: the chrome
/// reaches rendering through `engine as? RenderingEngine` and treats its absence as "none".
typealias ChromeEngine = TransportEngine & QueueEngine
/// A local engine: all three faces.
typealias PlayerEngine = ChromeEngine & RenderingEngine

/// Where the TV is in what it plays, as the remote screen shows it. `between`: an item just finished and
/// the TV fetches the next one of its list. `stopped`: stopped before the end, the session holds, and play
/// resumes where it was. `ended`: the list is over. The raw values are the shared vectors' and the JS's.
enum RemotePhase: String {
	case none, loading, playing, paused, between, stopped, ended
}

/// What a Play On device can be asked, from its supported commands (PlayOnCapabilities in Cast.types.ts).
struct PlayOnCapabilities: Equatable {
	var seek = false
	var skip = false
	var audioTracks = false
	var subtitleTracks = false
	var volume = false
	var mute = false
	var navigate = false
	var text = false
	var message = false
	var repeatMode = false

	/// The JS record.
	var body: [String: Bool] {
		[
			"seek": seek, "skip": skip, "audioTracks": audioTracks, "subtitleTracks": subtitleTracks, "volume": volume,
			"mute": mute, "navigate": navigate, "text": text, "message": message, "repeat": repeatMode,
		]
	}
}

/// A chrome engine that plays on a TV: the state the remote screen and the JS read besides the position.
protocol RemoteEngine: TransportEngine, QueueEngine {
	var phase: RemotePhase { get }
	/// Idle on a Stop, from the TV's remote or a sender, not on an error: `phase` is `stopped`, or `none` once nothing
	/// is left (iOS drops a foreign item's media).
	var stopRequested: Bool { get }
	/// What the TV shows is from before a load of ours that failed (refused, or never started): its stop or its end is
	/// not that load's. Until the next load or the TV playing.
	var afterFailedLoad: Bool { get }
	/// True from a suspension of the session to its resume: what the engine holds may be stale.
	var reconnecting: Bool { get }
	/// The list the engine cast, and where in it the TV plays, -1 when nowhere in it.
	var queueItemIds: [String] { get }
	var playingIndex: Int { get }
	/// The TV holds media without our receiver's item id: another app or sender loaded it.
	var foreign: Bool { get }
	/// The Cast metadata's title and first image of what the TV holds, whoever loaded it; nil without media.
	var mediaTitle: String? { get }
	var mediaImageUrl: String? { get }
	/// How the TV plays what it holds, in the receiver's word ("DirectPlay", "DirectStream", "Transcode"); nil unknown.
	var playMethod: String? { get }
	/// What a Play On device can be asked; nil for a Cast receiver, which takes what the engine has.
	var capabilities: PlayOnCapabilities? { get }
	/// What a Play On device plays can go on on this phone; a receiver's media status says it for Cast.
	var goesOnHere: Bool { get }
	/// Called on the main thread when anything but the position changed: phase, item, list, index, a track,
	/// `reconnecting`, the media's title or image.
	var onStateChanged: (() -> Void)? { get set }
	/// The account's server for the commands that follow, sending nothing now. It names no cap (Auto is measured
	/// at a send): the cap stays the one the last load or reload named.
	func useServer(_ server: ReceiverServer)
	/// Plays `request` on the TV under `server`, which the commands that follow carry; a newer load supersedes it.
	/// `sessionId`: the Cast session the caller checked, nothing sent once the engine is another one's; nil for its own.
	func load(
		server: ReceiverServer, request: ReceiverPlayRequest, sessionId: String?,
		completion: @escaping (CastLoadResult) -> Void
	)
	/// The item again where it is, under `server`: how a quality change applies its new cap. With
	/// `subtitleStreamIndex`, that subtitle instead (one the server just downloaded), and a server that names no cap
	/// keeps the TV's, as `useServer` does. With the subtitle, `audioStreamIndex` names the audio the TV plays as the
	/// server numbers it now; nil keeps the index it plays. `completion` hears how the receiver answered, or why
	/// nothing left.
	func reloadCurrentItem(
		server: ReceiverServer, subtitleStreamIndex: Int?, audioStreamIndex: Int?,
		completion: @escaping (CastLoadResult) -> Void
	)
}

/// Whether the chrome offers picture in picture: only an engine with a screen that can float.
func pictureInPictureSupported(by engine: ChromeEngine?) -> Bool {
	(engine as? RenderingEngine)?.isPictureInPictureSupported() == true
}

/// An engine without the rendering face has no screen on this device: it plays somewhere else.
func isRemoteEngine(_ engine: ChromeEngine?) -> Bool {
	guard let engine else { return false }
	return !(engine is RenderingEngine)
}

/// The engine's technical info, for the overlay and JS. An engine without a screen answers with
/// an empty table rather than not at all, so the overlay clears and the JS promise settles.
func readTechnicalInfo(from engine: ChromeEngine?, completion: @escaping ([String: Any]) -> Void) {
	guard let rendering = engine as? RenderingEngine else { return completion([:]) }
	rendering.getTechnicalInfo(completion: completion)
}

extension RemoteEngine {
	/// An engine with no receiver of its own to refuse a load (the fake TV) never shows what one left.
	var afterFailedLoad: Bool { false }
	var capabilities: PlayOnCapabilities? { nil }
	var goesOnHere: Bool { false }
}

extension RemoteEngine {
	/// A load for the session the engine is bound to, whichever it is.
	func load(server: ReceiverServer, request: ReceiverPlayRequest, completion: @escaping (CastLoadResult) -> Void) {
		load(server: server, request: request, sessionId: nil, completion: completion)
	}
}
