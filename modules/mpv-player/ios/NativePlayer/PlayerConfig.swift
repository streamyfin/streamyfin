import ExpoModulesCore
import Foundation

// Config records for the presented native player. The JS coordinator converts
// all Jellyfin ticks to seconds/ms before handing anything down — native code
// never sees ticks. Mirrored by modules/mpv-player/src/NativePlayerPresentation.types.ts.

struct CacheConfigRecord: Record {
	@Field var enabled: String?        // "auto", "yes", or "no"
	@Field var cacheSeconds: Int?
	@Field var maxBytes: Int?
	@Field var maxBackBytes: Int?
}

struct StreamConfigRecord: Record {
	@Field var url: String = ""
	@Field var headers: [String: String]?
	@Field var externalSubtitles: [String]?
	@Field var startPositionSec: Double?
	@Field var autoplay: Bool = true
	/// MPV track ids pre-resolved by JS (1-based; -1 disables subtitles).
	@Field var initialSubtitleMpvId: Int?
	@Field var initialAudioMpvId: Int?
	@Field var playMethod: String?     // "DirectPlay" | "DirectStream" | "Transcode"
	@Field var transcodeReasons: [String] = []
	/// What Auto asked the server for, as the technical info says it; none for a picked quality.
	@Field var autoQuality: String?
	@Field var cacheConfig: CacheConfigRecord?
	/// Source video dimensions (for zoom-to-fill subtitle compensation).
	@Field var videoWidth: Int?
	@Field var videoHeight: Int?
	/// A Live TV channel: no seek is offered and the chrome shows LIVE.
	@Field var isLive: Bool = false
}

struct MetadataRecord: Record {
	/// Jellyfin item id — identifies whether a load() swap changed the item.
	@Field var itemId: String?
	@Field var title: String?
	/// Second header line, e.g. "Series Name · S2E5".
	@Field var subtitle: String?
	@Field var artworkUri: String?
	/// Custom proxy auth headers for `artworkUri`, when it needs them.
	@Field var artworkHeaders: [String: String]?
	/// The artwork's width over its height, known before it loads; couched, the remote screen's image takes it.
	@Field var artworkAspectRatio: Double?
	@Field var isEpisode: Bool = false
	/// The item's length as the server gives it, in seconds: the scrubber's
	/// length while a stream opens, until the player reads the file's own.
	@Field var durationSec: Double?
}

struct ChapterRecord: Record {
	@Field var name: String?
	@Field var startSec: Double = 0
}

struct MediaSegmentRecord: Record {
	/// "Intro" | "Outro" | "Recap" | "Commercial" | "Preview"
	@Field var type: String = ""
	@Field var startSec: Double = 0
	@Field var endSec: Double = 0
	/// "none" | "ask" | "auto". Resolved on the JS side from the per-type skip
	/// settings so this player never reads settings and cannot drift from the
	/// JS players. "none" segments are not sent at all; absent means "ask".
	@Field var skipMode: String = "ask"
}

struct TrickplayRecord: Record {
	@Field var intervalMs: Double = 0  // Jellyfin Interval
	@Field var tileCols: Int = 0       // Jellyfin TileWidth (tiles per row)
	@Field var tileRows: Int = 0       // Jellyfin TileHeight (tiles per column)
	@Field var thumbWidth: Double = 0  // px per thumbnail
	@Field var thumbHeight: Double = 0
	/// Fully-formed per-sheet URLs, index = sheet index. Online these carry the
	/// ApiKey query param; offline they are file:// paths. Built by JS so the
	/// native side needs no URL templating and both cases are uniform.
	@Field var sheetUrls: [String] = []
	@Field var headers: [String: String]?
}

struct NextEpisodeRecord: Record {
	@Field var itemId: String = ""
	@Field var title: String = ""
	@Field var subtitle: String?
	@Field var imageUrl: String?
	/// 0 = no auto-countdown; show the "Next episode" button only.
	@Field var countdownSeconds: Double = 0
	/// The autoplay episode cap is reached: EOF shows the "Still watching?"
	/// card instead of auto-advancing (countdownSeconds is 0 in that case).
	@Field var stillWatchingRequired: Bool = false
}

/// A person of the X-Ray plugin's timeline (JS: toInSceneTimeline).
struct XRayPersonRecord: Record {
	@Field var name: String = ""
	/// The character.
	@Field var role: String?
	/// The headshot, loaded with the config's imageHeaders.
	@Field var imageUrl: String?
}

struct XRaySceneRecord: Record {
	@Field var startSec: Double = 0
	@Field var endSec: Double = 0
	/// Indexes into XRayRecord.people, leading roles first.
	@Field var people: [Int] = []
}

/// Who is on screen and when, from the X-Ray server plugin. The More menu's
/// In scene entry shows it.
struct XRayRecord: Record {
	@Field var people: [XRayPersonRecord] = []
	@Field var scenes: [XRaySceneRecord] = []
}

struct TrackMenuItemRecord: Record {
	@Field var label: String = ""
	/// Format, codec and flags, drawn under the label; nil when the label says it all.
	@Field var detail: String? = nil
	@Field var jellyfinIndex: Int = -1
	@Field var selected: Bool = false
	/// Burned-in subtitle / audio-change-under-transcode: selecting this item
	/// forces a stream re-negotiation in JS, so native must not optimistically
	/// checkmark it — the menu updates when JS pushes updateTrackMenus.
	@Field var requiresReload: Bool = false
}

struct TrackMenusRecord: Record {
	/// Includes the "Off" item (jellyfinIndex = -1), labeled by JS i18n.
	@Field var subtitles: [TrackMenuItemRecord] = []
	@Field var audio: [TrackMenuItemRecord] = []
	/// Max-bitrate options (online only; empty offline). jellyfinIndex carries
	/// the bitrate in bps, -1 = "Max", -2 = "Auto". Selecting always re-negotiates in JS.
	@Field var quality: [TrackMenuItemRecord] = []
}

struct EpisodeListItemRecord: Record {
	@Field var itemId: String = ""
	@Field var title: String = ""
	@Field var indexNumber: Int?
	@Field var imageUrl: String?
	/// 0-100; used to render a watched-progress bar under the thumbnail.
	@Field var progressPercent: Double = 0
	@Field var isCurrent: Bool = false
}

struct SubtitleSearchLanguageRecord: Record {
	@Field var code: String = ""   // ISO 639-2 three-letter code, e.g. "eng"
	@Field var name: String = ""   // Display name from JS i18n
}

/// One remote subtitle hit (display model; search/download logic stays in JS).
struct SubtitleSearchResultRecord: Record {
	@Field var id: String = ""
	@Field var name: String = ""
	@Field var providerName: String = ""
	@Field var format: String?
	@Field var language: String?
	@Field var communityRating: Double?
	@Field var downloadCount: Int?
	@Field var isHashMatch: Bool = false
	@Field var hearingImpaired: Bool = false
	@Field var aiTranslated: Bool = false
}

/// Pushed by JS to drive the subtitle-search sheet through its states.
struct SubtitleSearchStateRecord: Record {
	/// "idle" | "searching" | "results" | "error" | "downloading" | "applied"
	@Field var status: String = "idle"
	@Field var results: [SubtitleSearchResultRecord] = []
	@Field var errorMessage: String?
}

struct SubtitleStyleRecord: Record {
	@Field var scale: Double?
	@Field var scaleLocked: Bool = false
	@Field var marginY: Int?
	@Field var alignX: String?
	@Field var alignY: String?
	@Field var color: String?
	@Field var font: String?
	@Field var background: String?
	@Field var backgroundPadding: Int?
	@Field var assOverride: String?
}

struct UIOptionsRecord: Record {
	@Field var orientationLock: String = "landscape"  // "landscape" | "none"
	@Field var allowPip: Bool = true
	@Field var seekForwardSec: Double = 10
	@Field var seekBackwardSec: Double = 10
	@Field var initialPlaybackSpeed: Double = 1.0
	@Field var hapticsEnabled: Bool = true
	@Field var showVolumeSlider: Bool = true
	@Field var showBrightnessSlider: Bool = true
	@Field var horizontalSwipeSeekEnabled: Bool = true
	@Field var brightnessSwipeEnabled: Bool = true
	@Field var volumeSwipeEnabled: Bool = true
	@Field var holdToSpeedEnabled: Bool = true
	@Field var holdToSpeedRate: Double = 2.0
	@Field var pinchToZoomEnabled: Bool = true
	@Field var doubleTapToSeekEnabled: Bool = false
	@Field var confirmExitEnabled: Bool = true
	/// Remote subtitle search (online sessions with an API only).
	@Field var subtitleSearchEnabled: Bool = false
	@Field var subtitleSearchLanguages: [SubtitleSearchLanguageRecord] = []
	@Field var subtitleSearchDefaultLanguage: String = "eng"
	/// Localized UI labels from JS i18n (keys: skipIntro, skipCredits,
	/// nextEpisode, playNow, cancel, episodes, speed, audio, subtitles,
	/// chapters, technicalInfo, playbackError, close, off, quality,
	/// subtitleSize, subtitleSync, audioSync, volumeBoost, rotate,
	/// lockControls, unlock, zoomToFill, stillWatching, continueWatching,
	/// goBack, endsAt, stop, stopPlayback, stopPlayingTitle,
	/// stopPlayingConfirm — endsAt carries a %TIME% placeholder,
	/// stopPlayingTitle a %TITLE% placeholder). Native falls
	/// back to English for missing keys.
	@Field var strings: [String: String] = [:]
	/// The Cast button, and the texts of the output sheet it opens (JS: buildNativePlayerConfig).
	@Field var allowCast: Bool = false
	@Field var outputPickerStrings: [String: String] = [:]
}

struct SyncPlayPlaylistItemRecord: Record {
	@Field var itemId: String = ""
	@Field var playlistItemId: String = ""
	@Field var title: String = ""
	@Field var subtitle: String?
	/// Poster, loaded with the config's image headers.
	@Field var imageUrl: String?
}

struct SyncPlayStateRecord: Record {
	@Field var groupId: String = ""
	@Field var groupName: String = ""
	@Field var status: String = ""
	@Field var connected: Bool = false
	@Field var busy: Bool = false
	@Field var error: String?
	@Field var playlist: [SyncPlayPlaylistItemRecord] = []
	@Field var currentPlaylistItemId: String?
	@Field var repeatMode: String = "RepeatNone"
	@Field var shuffleMode: String = "Sorted"
	@Field var ignoreWait: Bool = false
	@Field var hasNext: Bool = false
	@Field var hasPrevious: Bool = false
	@Field var strings: [String: String] = [:]
}

struct SyncPlayCommandRecord: Record {
	@Field var commandId: String = ""
	@Field var groupId: String = ""
	@Field var playlistItemId: String = ""
	@Field var command: String = ""
	@Field var executeAtMs: Double = 0
	@Field var positionSec: Double = 0
}

struct PlayerPresentConfigRecord: Record {
	@Field var syncPlay: SyncPlayStateRecord?
	@Field var stream: StreamConfigRecord = StreamConfigRecord()
	@Field var metadata: MetadataRecord?
	/// Custom proxy auth headers for the thumbnails the player loads itself
	/// (episode list, next episode). Same server as the stream.
	@Field var imageHeaders: [String: String]?
	@Field var chapters: [ChapterRecord] = []
	@Field var segments: [MediaSegmentRecord] = []
	@Field var trickplay: TrickplayRecord?
	@Field var nextEpisode: NextEpisodeRecord?
	@Field var episodeList: [EpisodeListItemRecord] = []
	@Field var tracks: TrackMenusRecord?
	@Field var subtitleStyle: SubtitleStyleRecord?
	@Field var ui: UIOptionsRecord = UIOptionsRecord()
	/// Which engine decodes the stream ("mpv" | "exoplayer"). iOS builds mpv
	/// only: the module refuses any other name (NativeEngineKind) rather than
	/// running mpv in its place.
	@Field var engine: String?
}

/// The remote screen's colors, `#RRGGBB`, from the artwork (JS: RemotePlayerTint). Read by RemoteColors.of,
/// which falls back to the neutral on anything missing or unreadable.
struct RemoteTintRecord: Record {
	@Field var top: String?
	@Field var bottom: String?
	@Field var accent: String?
}

/// One line of the remote screen's technical info panel, what the TV plays (JS: RemoteTechnicalLine).
struct RemoteTechnicalLineRecord: Record {
	@Field var label: String = ""
	@Field var value: String = ""
}

/// A send that failed, as the remote screen says it (JS: RemotePlayerFailure).
struct RemotePlayerFailureRecord: Record {
	@Field var message: String = ""
	/// Offers Play here, which plays on the phone from where the TV is.
	@Field var canPlayHere: Bool = false
	/// The `failureMark` of the onError this failure answers; nil for a send's own failure.
	@Field var mark: Int? = nil
}

/// What JS sends to present the remote player: what the TV plays, described for the chrome. No stream
/// and no engine: the remote engine plays it on the TV (JS: RemotePlayerPresentConfig).
struct RemotePlayerConfigRecord: Record {
	@Field var metadata: MetadataRecord?
	/// The TV's name, under the transport.
	@Field var targetName: String?
	@Field var chapters: [ChapterRecord] = []
	@Field var segments: [MediaSegmentRecord] = []
	@Field var trickplay: TrickplayRecord?
	@Field var nextEpisode: NextEpisodeRecord?
	@Field var episodeList: [EpisodeListItemRecord] = []
	@Field var tracks: TrackMenusRecord?
	@Field var ui: UIOptionsRecord = UIOptionsRecord()
	/// Nil until JS has the artwork's color: the screen starts on the neutral.
	@Field var tint: RemoteTintRecord?
	/// Custom proxy auth headers for the server's images (artwork, episode list).
	@Field var imageHeaders: [String: String]?
	/// The TV plays media our server does not know: the reduced player (RemoteScreenModel).
	@Field var reduced: Bool = false
	/// "panel" | "fullScreen": where the screen stands.
	@Field var place: String = "fullScreen"
	/// Full screen opened from the panel: its chevron and its drag ask for the panel back.
	@Field var closesToPanel: Bool = false

	/// The config the chrome's view model takes, with an empty stream it never loads.
	func toPresentConfig() -> PlayerPresentConfigRecord {
		var config = PlayerPresentConfigRecord()
		config.metadata = metadata
		config.chapters = chapters
		config.segments = segments
		config.trickplay = trickplay
		config.nextEpisode = nextEpisode
		config.episodeList = episodeList
		config.tracks = tracks
		config.ui = ui
		config.imageHeaders = imageHeaders
		return config
	}
}

struct AudioRateRangeRecord: Record {
	@Field var min: Double = 1
	@Field var max: Double = 1
}

/// Which buttons the audio screen draws, and which answer (JS: AudioPlayerCapabilities).
struct AudioPlayerCapabilitiesRecord: Record {
	@Field var shuffle: Bool = false
	@Field var shuffleEnabled: Bool = false
	@Field("repeat") var repeatMode: Bool = false
	@Field var favorite: Bool = false
	@Field var queue: Bool = false
	@Field var queueEdit: Bool = false
	@Field var sleepTimer: Bool = false
	@Field var speed: AudioRateRangeRecord?
	@Field var bookmark: Bool = false
	@Field var bookPanel: Bool = false
	@Field var showsPreviousNext: Bool = false
	@Field var canGoNext: Bool = false
}

/// A line of one of the audio screen's menus (JS: AudioPlayerMenuLine).
struct AudioPlayerMenuLineRecord: Record {
	@Field var id: String = ""
	/// "more" | "sleepTimer" | "speed".
	@Field var group: String = ""
	@Field var label: String = ""
	/// "title" for the menu's heading.
	@Field var role: String?
	@Field var icon: String?
	@Field var checked: Bool = false
	@Field var enabled: Bool = true
	@Field var destructive: Bool = false
	@Field var separatorBefore: Bool = false

	/// Nil for a button this version does not have.
	func toLine() -> AudioMenuLine? {
		AudioMenuGroup(rawValue: group).map {
			AudioMenuLine(
				id: id, group: $0, label: label, isTitle: role == "title", icon: icon, checked: checked, enabled: enabled,
				destructive: destructive, separatorBefore: separatorBefore
			)
		}
	}
}

struct AudioPlayerListTabRecord: Record {
	@Field var id: String = ""
	@Field var title: String = ""
}

struct AudioPlayerListRowRecord: Record {
	@Field var id: String = ""
	@Field var title: String = ""
	@Field var subtitle: String?
	@Field var imageUri: String?
	@Field var number: String?
	@Field var icon: String?
	@Field var trailing: String?
	@Field var busy: String?
	@Field var check: String?
}

struct AudioPlayerListActionRecord: Record {
	@Field var id: String = ""
	@Field var title: String = ""
	@Field var showsPosition: Bool = false
}

struct AudioPlayerListPromptRecord: Record {
	@Field var title: String = ""
	@Field var value: String = ""
	@Field var placeholder: String = ""
	@Field var confirm: String = ""
	@Field var cancel: String = ""
	@Field var error: String?
	@Field var busy: String?
}

/// The list the audio screen's panel shows (JS: AudioPlayerList).
struct AudioPlayerListRecord: Record {
	@Field var id: String = ""
	@Field var title: String = ""
	@Field var tabs: [AudioPlayerListTabRecord] = []
	@Field var caption: String?
	@Field var note: String?
	@Field var emptyTitle: String?
	@Field var emptyText: String = ""
	@Field var editable: Bool = false
	@Field var reorder: Bool = true
	@Field var showsProgress: Bool = false
	@Field var currentId: String?
	@Field var currentLabel: String?
	@Field var nextLabel: String?
	@Field var offset: Int = 0
	@Field var first: Int = 0
	@Field var total: Int = 0
	@Field var rows: [AudioPlayerListRowRecord] = []
	@Field var action: AudioPlayerListActionRecord?
	@Field var prompt: AudioPlayerListPromptRecord?
	@Field var error: String?

	func toList() -> PlayerList {
		PlayerList(
			id: id, title: title, tabs: tabs.map { PlayerListTab(id: $0.id, title: $0.title) }, caption: caption, note: note,
			emptyTitle: emptyTitle, emptyText: emptyText, editable: editable, reorder: reorder, showsProgress: showsProgress,
			currentId: currentId, currentLabel: currentLabel, nextLabel: nextLabel, offset: offset, total: total, first: first,
			rows: rows.map {
				PlayerListRow(
					id: $0.id, title: $0.title, subtitle: $0.subtitle, imageUrl: $0.imageUri, number: $0.number, icon: $0.icon,
					trailing: $0.trailing, busy: $0.busy, check: $0.check
				)
			},
			action: action.map { PlayerListActionRow(id: $0.id, title: $0.title, showsPosition: $0.showsPosition) },
			prompt: prompt.map {
				PlayerListPrompt(
					title: $0.title, value: $0.value, placeholder: $0.placeholder, confirm: $0.confirm, cancel: $0.cancel,
					error: $0.error, busy: $0.busy
				)
			},
			error: error
		)
	}
}

/// What only a book shows (JS: AudioPlayerBook).
struct AudioPlayerBookRecord: Record {
	@Field var chapterTitle: String?
	@Field var chapterCount: String?
	@Field var note: String?
	@Field var speedLabel: String = ""
	@Field var speedOn: Bool = false
	@Field var bookmarked: Bool = false

	func toBookInput() -> AudioBookInput {
		AudioBookInput(
			chapterTitle: chapterTitle, chapterCount: chapterCount, note: note, speedLabel: speedLabel, speedOn: speedOn,
			bookmarked: bookmarked
		)
	}
}

/// What JS sends of the audio session, music or a book (JS: AudioPlayerPresentConfig). No stream and no engine: the
/// session plays, on this device or on a TV.
struct AudioPlayerConfigRecord: Record {
	/// "music" | "book".
	@Field var kind: String = "music"
	@Field var metadata: MetadataRecord?
	@Field var playing: Bool = false
	@Field var loading: Bool = false
	@Field var positionSec: Double = 0
	@Field var durationSec: Double = 0
	@Field var capabilities: AudioPlayerCapabilitiesRecord = AudioPlayerCapabilitiesRecord()
	@Field var shuffled: Bool = false
	/// "off" | "all" | "one".
	@Field("repeat") var repeatMode: String = "off"
	@Field var favorite: Bool = false
	/// The time left under the moon; nil when the timer is off.
	@Field var sleepTimerLabel: String?
	/// The same as VoiceOver says it, in minutes; nil when the timer is off.
	@Field var sleepTimerSpoken: String?
	@Field var rate: Double = 1
	/// The TV's name; nil on this device.
	@Field var outputName: String?
	/// The TV's session is coming back.
	@Field var reconnecting: Bool = false
	@Field var menu: [AudioPlayerMenuLineRecord]?
	/// The list panel is open as long as there is one.
	@Field var list: AudioPlayerListRecord?
	/// Nil for music.
	@Field var book: AudioPlayerBookRecord?
	/// The technical info panel's lines, sent while it is open.
	@Field var technicalLines: [RemoteTechnicalLineRecord]?
	/// Nil until JS has the artwork's color: the screen starts on the neutral.
	@Field var tint: RemoteTintRecord?
	@Field var ui: UIOptionsRecord = UIOptionsRecord()
	/// Custom proxy auth headers for the server's images.
	@Field var imageHeaders: [String: String]?
	/// "panel" | "fullScreen": where the screen stands.
	@Field var place: String = "fullScreen"
	/// Full screen opened from the panel: its chevron and its drag ask for the panel back.
	@Field var closesToPanel: Bool = false

	/// The config the chrome's view model takes, with an empty stream it never loads.
	func toPresentConfig() -> PlayerPresentConfigRecord {
		var config = PlayerPresentConfigRecord()
		config.metadata = metadata
		config.ui = ui
		config.imageHeaders = imageHeaders
		return config
	}

	func toScreenInput() -> AudioScreenInput {
		AudioScreenInput(
			kind: kind,
			loading: loading,
			durationSec: durationSec,
			capabilities: AudioCapabilities(
				shuffle: capabilities.shuffle,
				shuffleEnabled: capabilities.shuffleEnabled,
				repeatMode: capabilities.repeatMode,
				favorite: capabilities.favorite,
				queue: capabilities.queue,
				queueEdit: capabilities.queueEdit,
				sleepTimer: capabilities.sleepTimer,
				speed: capabilities.speed.map { AudioRateRange(min: $0.min, max: $0.max) },
				bookmark: capabilities.bookmark,
				bookPanel: capabilities.bookPanel,
				showsPreviousNext: capabilities.showsPreviousNext,
				canGoNext: capabilities.canGoNext
			),
			shuffled: shuffled,
			repeatMode: AudioRepeat(rawValue: repeatMode) ?? .off,
			favorite: favorite,
			sleepTimerLabel: sleepTimerLabel,
			outputName: outputName,
			reconnecting: reconnecting,
			menu: (menu ?? []).compactMap { $0.toLine() },
			book: book?.toBookInput()
		)
	}
}

extension StreamConfigRecord {
	/// Convert to the engine's load config. Returns nil for an unparseable URL.
	func toVideoLoadConfig() -> VideoLoadConfig? {
		guard let videoURL = URL(string: url) else { return nil }
		return VideoLoadConfig(
			url: videoURL,
			requestedURL: url,
			headers: headers,
			externalSubtitles: externalSubtitles,
			startPosition: startPositionSec,
			autoplay: autoplay,
			initialSubtitleId: initialSubtitleMpvId,
			initialAudioId: initialAudioMpvId,
			cacheEnabled: cacheConfig?.enabled,
			cacheSeconds: cacheConfig?.cacheSeconds,
			demuxerMaxBytes: cacheConfig?.maxBytes,
			demuxerMaxBackBytes: cacheConfig?.maxBackBytes,
			isLive: isLive
		)
	}
}
