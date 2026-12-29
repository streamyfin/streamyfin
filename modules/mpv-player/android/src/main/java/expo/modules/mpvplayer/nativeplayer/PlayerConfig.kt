package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.nativeplayer.audio.AudioBookInput
import expo.modules.mpvplayer.nativeplayer.audio.AudioCapabilities
import expo.modules.mpvplayer.nativeplayer.audio.AudioMenuGroup
import expo.modules.mpvplayer.nativeplayer.audio.AudioMenuLine
import expo.modules.mpvplayer.nativeplayer.audio.AudioRateRange
import expo.modules.mpvplayer.nativeplayer.audio.AudioRepeat
import expo.modules.mpvplayer.nativeplayer.audio.AudioScreenInput
import expo.modules.mpvplayer.nativeplayer.audio.PlayerList
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListActionRow
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListPrompt
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListRow
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListTab
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig

class CacheConfigRecord : Record {
    @Field var enabled: String? = null        // "auto", "yes", or "no"
    @Field var cacheSeconds: Int? = null
    @Field var maxBytes: Int? = null
    @Field var maxBackBytes: Int? = null
}

class StreamConfigRecord : Record {
    @Field var url: String = ""
    @Field var headers: Map<String, String>? = null
    @Field var externalSubtitles: List<String>? = null
    @Field var startPositionSec: Double? = null
    @Field var autoplay: Boolean = true
    @Field var initialSubtitleMpvId: Int? = null
    @Field var initialAudioMpvId: Int? = null
    @Field var playMethod: String? = null     // "DirectPlay" | "DirectStream" | "Transcode"
    @Field var transcodeReasons: List<String> = emptyList()
    /** What Auto asked the server for, as the technical info says it; none for a picked quality. */
    @Field var autoQuality: String? = null
    @Field var cacheConfig: CacheConfigRecord? = null
    @Field var videoWidth: Int? = null
    @Field var videoHeight: Int? = null
    @Field var contentFrameRate: Double? = null
    /** A Live TV channel: no seek is offered and the chrome shows LIVE. */
    @Field var isLive: Boolean = false

    fun toVideoLoadConfig(): VideoLoadConfig? {
        if (url.isBlank()) return null
        return VideoLoadConfig(
            url = url,
            headers = headers,
            externalSubtitles = externalSubtitles,
            startPosition = startPositionSec,
            autoplay = autoplay,
            initialSubtitleId = initialSubtitleMpvId,
            initialAudioId = initialAudioMpvId,
            cacheEnabled = cacheConfig?.enabled,
            cacheSeconds = cacheConfig?.cacheSeconds,
            demuxerMaxBytes = cacheConfig?.maxBytes,
            demuxerMaxBackBytes = cacheConfig?.maxBackBytes,
            contentFrameRate = contentFrameRate,
            isLive = isLive
        )
    }
}

class MetadataRecord : Record {
    @Field var itemId: String? = null
    @Field var title: String? = null
    @Field var subtitle: String? = null
    @Field var artworkUri: String? = null
    // Typed loosely: a value Expo cannot convert would reject the whole config.
    @Field var artworkHeaders: Map<String, Any?>? = null
    // The artwork's width over its height, known before it loads; couched, the remote screen's image takes it.
    @Field var artworkAspectRatio: Double? = null
    @Field var isEpisode: Boolean = false
    // The item's length as the server gives it: the bar's while a stream opens (see OpeningLength).
    @Field var durationSec: Double? = null
}

class ChapterRecord : Record {
    @Field var name: String? = null
    @Field var startSec: Double = 0.0
}

class MediaSegmentRecord : Record {
    // Jellyfin's MediaSegmentType: Intro | Outro | Recap | Commercial | Preview
    @Field var type: String = ""
    @Field var startSec: Double = 0.0
    @Field var endSec: Double = 0.0
    // Resolved on the JS side so this player never reads settings and cannot
    // drift from the others: "ask" shows the pill, "auto" skips on its own.
    // "none" segments are dropped before they are sent.
    @Field var skipMode: String = "ask"
}

class TrickplayRecord : Record {
    @Field var intervalMs: Double = 0.0
    @Field var tileCols: Int = 0
    @Field var tileRows: Int = 0
    @Field var thumbWidth: Double = 0.0
    @Field var thumbHeight: Double = 0.0
    @Field var sheetUrls: List<String> = emptyList()
    @Field var headers: Map<String, String>? = null
}

/** A person of the X-Ray plugin's timeline (JS: toInSceneTimeline). */
class XRayPersonRecord : Record {
    @Field var name: String = ""
    /** The character. */
    @Field var role: String? = null
    @Field var imageUrl: String? = null
}

class XRaySceneRecord : Record {
    @Field var startSec: Double = 0.0
    @Field var endSec: Double = 0.0
    /** Indexes into XRayRecord.people, leading roles first. */
    @Field var people: List<Int> = emptyList()
}

/** Who is on screen and when, from the X-Ray server plugin. The More menu's In scene entry shows it. */
class XRayRecord : Record {
    @Field var people: List<XRayPersonRecord> = emptyList()
    @Field var scenes: List<XRaySceneRecord> = emptyList()
}

class NextEpisodeRecord : Record {
    @Field var itemId: String = ""
    @Field var title: String = ""
    @Field var subtitle: String? = null
    @Field var imageUrl: String? = null
    @Field var countdownSeconds: Double = 0.0
    @Field var stillWatchingRequired: Boolean = false
}

class TrackMenuItemRecord : Record {
    @Field var label: String = ""
    /** Format, codec and flags, drawn under the label; null when the label says it all. */
    @Field var detail: String? = null
    @Field var jellyfinIndex: Int = -1
    @Field var selected: Boolean = false
    @Field var requiresReload: Boolean = false
}

class TrackMenusRecord : Record {
    @Field var subtitles: List<TrackMenuItemRecord> = emptyList()
    @Field var audio: List<TrackMenuItemRecord> = emptyList()
    @Field var quality: List<TrackMenuItemRecord> = emptyList()
}

class EpisodeListItemRecord : Record {
    @Field var itemId: String = ""
    @Field var title: String = ""
    @Field var indexNumber: Int? = null
    @Field var imageUrl: String? = null
    @Field var progressPercent: Double = 0.0
    @Field var isCurrent: Boolean = false
}

class SubtitleSearchLanguageRecord : Record {
    @Field var code: String = ""   // ISO 639-2 three-letter code, e.g. "eng"
    @Field var name: String = ""   // Display name from JS i18n
}

class SubtitleSearchResultRecord : Record {
    @Field var id: String = ""
    @Field var name: String = ""
    @Field var providerName: String = ""
    @Field var format: String? = null
    @Field var language: String? = null
    @Field var communityRating: Double? = null
    @Field var downloadCount: Int? = null
    @Field var isHashMatch: Boolean = false
    @Field var hearingImpaired: Boolean = false
    @Field var aiTranslated: Boolean = false
}

class SubtitleSearchStateRecord : Record {
    @Field var status: String = "idle"
    @Field var results: List<SubtitleSearchResultRecord> = emptyList()
    @Field var errorMessage: String? = null
}

class SubtitleStyleRecord : Record {
    @Field var scale: Double? = null
    @Field var renderScaleMultiplier: Double = 1.0
    @Field var scaleLocked: Boolean = false
    @Field var marginY: Int? = null
    @Field var alignX: String? = null
    @Field var alignY: String? = null
    @Field var color: String? = null
    @Field var font: String? = null
    @Field var background: String? = null
    @Field var backgroundPadding: Int? = null
    @Field var assOverride: String? = null
}

class UIOptionsRecord : Record {
    @Field var orientationLock: String = "landscape"  // "landscape" | "none"
    @Field var allowPip: Boolean = true
    @Field var seekForwardSec: Double = 10.0
    @Field var seekBackwardSec: Double = 10.0
    @Field var initialPlaybackSpeed: Double = 1.0
    @Field var hapticsEnabled: Boolean = true
    @Field var showVolumeSlider: Boolean = true
    @Field var showBrightnessSlider: Boolean = true
    @Field var horizontalSwipeSeekEnabled: Boolean = true
    @Field var brightnessSwipeEnabled: Boolean = true
    @Field var volumeSwipeEnabled: Boolean = true
    @Field var holdToSpeedEnabled: Boolean = true
    @Field var holdToSpeedRate: Double = 2.0
    @Field var pinchToZoomEnabled: Boolean = true
    @Field var doubleTapToSeekEnabled: Boolean = false
    @Field var confirmExitEnabled: Boolean = true
    @Field var subtitleSearchEnabled: Boolean = false
    @Field var subtitleSearchLanguages: List<SubtitleSearchLanguageRecord> = emptyList()
    @Field var subtitleSearchDefaultLanguage: String = "eng"
    @Field var strings: Map<String, String> = emptyMap()
    // The Cast button, and the texts of the output sheet it opens (JS: buildNativePlayerConfig).
    @Field var allowCast: Boolean = false
    @Field var outputPickerStrings: Map<String, String> = emptyMap()
}

class PlayerPresentConfigRecord : Record {
    @Field var stream: StreamConfigRecord = StreamConfigRecord()
    @Field var metadata: MetadataRecord? = null
    /** Custom proxy auth headers for the images the player loads itself (In scene headshots). Same server as the stream. */
    @Field var imageHeaders: Map<String, String>? = null
    @Field var chapters: List<ChapterRecord> = emptyList()
    @Field var segments: List<MediaSegmentRecord> = emptyList()
    @Field var trickplay: TrickplayRecord? = null
    @Field var nextEpisode: NextEpisodeRecord? = null
    @Field var episodeList: List<EpisodeListItemRecord> = emptyList()
    @Field var tracks: TrackMenusRecord? = null
    @Field var subtitleStyle: SubtitleStyleRecord? = null
    @Field var ui: UIOptionsRecord = UIOptionsRecord()
    @Field var syncPlay: SyncPlayStateRecord? = null
    // Which engine the chrome builds: "mpv" (the default) or "exoplayer". iOS builds mpv only, and both
    // platforms refuse at present a name they do not build.
    @Field var engine: String? = null
    // mpv's video output driver: "gpu-next" (default) or "gpu". Not sent for
    // ExoPlayer or on iOS.
    @Field var voDriver: String? = null
}

/**
 * What JS sends to present the remote player: what the TV plays, described for the chrome. No stream and
 * no engine: the remote engine plays it on the TV (JS: RemotePlayerPresentConfig).
 */
/** The remote screen's colors, `#RRGGBB` (JS: RemotePlayerTint); RemoteColors reads them. */
class RemoteTintRecord : Record {
    @Field var top: String? = null
    @Field var bottom: String? = null
    @Field var accent: String? = null
}

/** One line of the remote screen's technical info panel, what the TV plays (JS: RemoteTechnicalLine). */
class RemoteTechnicalLineRecord : Record {
    @Field var label: String = ""
    @Field var value: String = ""
}

/** A send that failed, as the remote screen says it (JS: RemotePlayerFailure). */
class RemotePlayerFailureRecord : Record {
    @Field var message: String = ""
    /** Offers Play here, which plays on the phone from where the TV is. */
    @Field var canPlayHere: Boolean = false
    /** The `failureMark` of the onError this failure answers; null for a send's own failure. */
    @Field var mark: Int? = null
}

class RemotePlayerConfigRecord : Record {
    @Field var metadata: MetadataRecord? = null
    /** The TV's name, under the transport. */
    @Field var targetName: String? = null
    @Field var chapters: List<ChapterRecord> = emptyList()
    @Field var segments: List<MediaSegmentRecord> = emptyList()
    @Field var trickplay: TrickplayRecord? = null
    @Field var nextEpisode: NextEpisodeRecord? = null
    @Field var episodeList: List<EpisodeListItemRecord> = emptyList()
    @Field var tracks: TrackMenusRecord? = null
    @Field var ui: UIOptionsRecord = UIOptionsRecord()
    /** Null until JS knows the artwork's color: the screen starts on the neutral. */
    @Field var tint: RemoteTintRecord? = null
    /** Custom proxy auth headers for the images the screen loads itself, when the artwork has none of its own. */
    @Field var imageHeaders: Map<String, String>? = null
    /** The TV plays media our server does not know: the reduced player (RemoteScreenModel). */
    @Field var reduced: Boolean = false

    /** The config the chrome's view model takes, with an empty stream it never loads. */
    fun toPresentConfig(): PlayerPresentConfigRecord {
        val remote = this
        return PlayerPresentConfigRecord().apply {
            metadata = remote.metadata
            chapters = remote.chapters
            segments = remote.segments
            trickplay = remote.trickplay
            nextEpisode = remote.nextEpisode
            episodeList = remote.episodeList
            tracks = remote.tracks
            ui = remote.ui
        }
    }
}

class AudioRateRangeRecord : Record {
    @Field var min: Double = 1.0
    @Field var max: Double = 1.0
}

/** Which buttons the audio screen draws, and which answer (JS: AudioPlayerCapabilities). */
class AudioPlayerCapabilitiesRecord : Record {
    @Field var shuffle: Boolean = false
    @Field var shuffleEnabled: Boolean = false
    @Field var repeat: Boolean = false
    @Field var favorite: Boolean = false
    @Field var queue: Boolean = false
    @Field var queueEdit: Boolean = false
    @Field var sleepTimer: Boolean = false
    @Field var speed: AudioRateRangeRecord? = null
    @Field var bookmark: Boolean = false
    @Field var bookPanel: Boolean = false
    @Field var showsPreviousNext: Boolean = false
    @Field var canGoNext: Boolean = false
}

/** A line of one of the audio screen's menus (JS: AudioPlayerMenuLine). */
class AudioPlayerMenuLineRecord : Record {
    @Field var id: String = ""
    /** "more" | "sleepTimer" | "speed". */
    @Field var group: String = ""
    @Field var label: String = ""
    /** "title" for the menu's heading. */
    @Field var role: String? = null
    @Field var icon: String? = null
    @Field var checked: Boolean = false
    @Field var enabled: Boolean = true
    @Field var destructive: Boolean = false
    @Field var separatorBefore: Boolean = false

    /** Null for a button this version does not have. */
    internal fun toLine(): AudioMenuLine? = AudioMenuGroup.of(group)?.let {
        AudioMenuLine(id, it, label, role == "title", icon, checked, enabled, destructive, separatorBefore)
    }
}

class AudioPlayerListTabRecord : Record {
    @Field var id: String = ""
    @Field var title: String = ""
}

class AudioPlayerListRowRecord : Record {
    @Field var id: String = ""
    @Field var title: String = ""
    @Field var subtitle: String? = null
    @Field var imageUri: String? = null
    @Field var number: String? = null
    @Field var icon: String? = null
    @Field var trailing: String? = null
    @Field var busy: String? = null
    @Field var check: String? = null
}

class AudioPlayerListActionRecord : Record {
    @Field var id: String = ""
    @Field var title: String = ""
    @Field var showsPosition: Boolean = false
}

class AudioPlayerListPromptRecord : Record {
    @Field var title: String = ""
    @Field var value: String = ""
    @Field var placeholder: String = ""
    @Field var confirm: String = ""
    @Field var cancel: String = ""
    @Field var error: String? = null
    @Field var busy: String? = null
}

/** The list the audio screen's panel shows (JS: AudioPlayerList). */
class AudioPlayerListRecord : Record {
    @Field var id: String = ""
    @Field var title: String = ""
    @Field var tabs: List<AudioPlayerListTabRecord> = emptyList()
    @Field var caption: String? = null
    @Field var note: String? = null
    @Field var emptyTitle: String? = null
    @Field var emptyText: String = ""
    @Field var editable: Boolean = false
    @Field var reorder: Boolean = true
    @Field var showsProgress: Boolean = false
    @Field var currentId: String? = null
    @Field var currentLabel: String? = null
    @Field var nextLabel: String? = null
    @Field var offset: Int = 0
    @Field var first: Int = 0
    @Field var total: Int = 0
    @Field var rows: List<AudioPlayerListRowRecord> = emptyList()
    @Field var action: AudioPlayerListActionRecord? = null
    @Field var prompt: AudioPlayerListPromptRecord? = null
    @Field var error: String? = null

    internal fun toList() = PlayerList(
        id = id, title = title, tabs = tabs.map { PlayerListTab(it.id, it.title) }, caption = caption, note = note,
        emptyTitle = emptyTitle, emptyText = emptyText, editable = editable, reorder = reorder, showsProgress = showsProgress,
        currentId = currentId, currentLabel = currentLabel, nextLabel = nextLabel, offset = offset, total = total,
        first = first,
        rows = rows.map {
            PlayerListRow(it.id, it.title, it.subtitle, it.imageUri, it.number, it.icon, it.trailing, it.busy, it.check)
        },
        action = action?.let { PlayerListActionRow(it.id, it.title, it.showsPosition) },
        prompt = prompt?.let { PlayerListPrompt(it.title, it.value, it.placeholder, it.confirm, it.cancel, it.error, it.busy) },
        error = error,
    )
}

/** What only a book shows (JS: AudioPlayerBook). */
class AudioPlayerBookRecord : Record {
    @Field var chapterTitle: String? = null
    @Field var chapterCount: String? = null
    @Field var note: String? = null
    @Field var speedLabel: String = ""
    @Field var speedOn: Boolean = false
    @Field var bookmarked: Boolean = false

    internal fun toBookInput() = AudioBookInput(chapterTitle, chapterCount, note, speedLabel, speedOn, bookmarked)
}

/**
 * What JS sends of the audio session, music or a book (JS: AudioPlayerPresentConfig). No stream and no engine: the
 * session plays, on this device or on a TV.
 */
class AudioPlayerConfigRecord : Record {
    /** "music" | "book". */
    @Field var kind: String = "music"
    @Field var metadata: MetadataRecord? = null
    @Field var playing: Boolean = false
    @Field var loading: Boolean = false
    @Field var positionSec: Double = 0.0
    @Field var durationSec: Double = 0.0
    @Field var capabilities: AudioPlayerCapabilitiesRecord = AudioPlayerCapabilitiesRecord()
    @Field var shuffled: Boolean = false
    /** "off" | "all" | "one". */
    @Field var repeat: String = "off"
    @Field var favorite: Boolean = false
    /** The time left under the moon; null when the timer is off. */
    @Field var sleepTimerLabel: String? = null
    /** The same as TalkBack says it, in minutes; null when the timer is off. */
    @Field var sleepTimerSpoken: String? = null
    @Field var rate: Double = 1.0
    /** The TV's name; null on this device. */
    @Field var outputName: String? = null
    /** The TV's session is coming back. */
    @Field var reconnecting: Boolean = false
    @Field var menu: List<AudioPlayerMenuLineRecord>? = null
    /** The list panel is open as long as there is one. */
    @Field var list: AudioPlayerListRecord? = null
    /** Null for music. */
    @Field var book: AudioPlayerBookRecord? = null
    /** The technical info panel's lines, sent while it is open. */
    @Field var technicalLines: List<RemoteTechnicalLineRecord>? = null
    /** Null until JS knows the artwork's color: the screen starts on the neutral. */
    @Field var tint: RemoteTintRecord? = null
    @Field var ui: UIOptionsRecord = UIOptionsRecord()
    /** Custom proxy auth headers for the images the screen loads itself, when the artwork has none of its own. */
    @Field var imageHeaders: Map<String, String>? = null

    /** The config the chrome's view model takes, with an empty stream it never loads. */
    fun toPresentConfig(): PlayerPresentConfigRecord {
        val audio = this
        return PlayerPresentConfigRecord().apply {
            metadata = audio.metadata
            ui = audio.ui
        }
    }

    internal fun toScreenInput() = AudioScreenInput(
        kind = kind,
        loading = loading,
        durationSec = durationSec,
        capabilities = AudioCapabilities(
            shuffle = capabilities.shuffle,
            shuffleEnabled = capabilities.shuffleEnabled,
            repeatMode = capabilities.repeat,
            favorite = capabilities.favorite,
            queue = capabilities.queue,
            queueEdit = capabilities.queueEdit,
            sleepTimer = capabilities.sleepTimer,
            speed = capabilities.speed?.let { AudioRateRange(it.min, it.max) },
            bookmark = capabilities.bookmark,
            bookPanel = capabilities.bookPanel,
            showsPreviousNext = capabilities.showsPreviousNext,
            canGoNext = capabilities.canGoNext,
        ),
        shuffled = shuffled,
        repeatMode = AudioRepeat.of(repeat),
        favorite = favorite,
        sleepTimerLabel = sleepTimerLabel,
        outputName = outputName,
        reconnecting = reconnecting,
        menu = menu.orEmpty().mapNotNull { it.toLine() },
        book = book?.toBookInput(),
    )
}
