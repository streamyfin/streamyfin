package expo.modules.mpvplayer.audio

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import expo.modules.mpvplayer.MPVLayerRenderer
import expo.modules.mpvplayer.MPVLib
import expo.modules.mpvplayer.MpvStreamAccess
import expo.modules.mpvplayer.MpvTrustAnchors
import expo.modules.mpvplayer.applyMpvTlsOptions
import expo.modules.mpvplayer.nativeplayer.MpvOwnership
import expo.modules.mpvplayer.playback.MediaPlaybackController
import expo.modules.mpvplayer.playback.MediaPlaybackTarget
import expo.modules.mpvplayer.playback.NowPlayingInfo
import org.json.JSONArray
import org.json.JSONException
import kotlin.math.abs

/**
 * The audio engine: [AudioCore] on an mpv with no picture, the media session, the notification and the
 * foreground service. It holds the track that plays and the next one, nothing more; the app's audio session
 * decides the rest. Everything runs on one thread of its own, so lock screen and headset commands are carried
 * out even when JS is busy (rule 4 of the core).
 *
 * mpv is taken through [MpvOwnership] at the first load and given back at a stop, or at once to a video that
 * asks for it (the video stops the music). The handle itself is kept for the engine's life, so a stop costs no new
 * one, and destroyed when the engine is released: until then the native side holds it (see [MPVLib]).
 */
class AudioEngine internal constructor(
    context: Context,
    private val emit: (AudioEvent) -> Unit,
    looper: Looper?,
    // Tests replace mpv with a recorder.
    private val player: AudioPlayerPort?,
) : MPVLib.EventObserver, MediaPlaybackTarget {
    constructor(context: Context, emit: (AudioEvent) -> Unit) : this(context, emit, null, null)

    companion object {
        private const val TAG = "AudioEngine"
        private const val SESSION_TAG = "StreamyfinAudio"
        private const val TICK_MS = 1000L

        // A seek's restart lands near its target. One far from it is the file's own start, which mpv also
        // reports as a restart: taken for the seek, the positions from 0 would follow it.
        private const val SEEK_LANDED_TOLERANCE_SECONDS = 3.0

        // With no restart near the target by then (a stream that cannot seek), the seek is taken as done so
        // positions flow again.
        private const val SEEK_DONE_TIMEOUT_MS = 10_000L

        /** The error of a load refused because a video holds mpv. */
        const val BUSY = "busy"

        /**
         * The loadfile command for this mpv. From 0.38 an index comes before the per-file options (-1: the
         * flags decide); before, the options came third.
         */
        fun loadfileCommand(url: String, flags: String, options: String?, mpvVersion: String?): Array<String> {
            if (options == null) return arrayOf("loadfile", url, flags)
            return if (versionAtLeast(mpvVersion, 0, 38)) {
                arrayOf("loadfile", url, flags, "-1", options)
            } else {
                arrayOf("loadfile", url, flags, options)
            }
        }

        internal fun versionAtLeast(version: String?, major: Int, minor: Int): Boolean {
            val match = Regex("""(\d+)\.(\d+)""").find(version ?: return true) ?: return true
            val (foundMajor, foundMinor) = match.destructured
            val a = foundMajor.toInt()
            return a > major || (a == major && foundMinor.toInt() >= minor)
        }

        private fun errorMessage(code: Int) = when (code) {
            -13 -> "loading failed"
            -14 -> "audio output failed"
            -16 -> "nothing to play"
            -17 -> "unknown format"
            else -> "mpv error $code"
        }
    }

    private val context: Context = context.applicationContext
    private val thread: HandlerThread? = if (looper == null) HandlerThread("streamyfin-audio").apply { start() } else null
    private val handler = Handler(looper ?: thread!!.looper)
    private val mainHandler = Handler(Looper.getMainLooper())

    // The player under the core. Not the engine itself: its stop() and the session's stop() mean two things.
    private val port = object : AudioPlayerPort {
        override fun load(track: AudioTrack, startSeconds: Double, paused: Boolean) = portLoad(track, startSeconds, paused)
        override fun setNext(track: AudioTrack?) = portSetNext(track)
        override fun setPaused(paused: Boolean) = portSetPaused(paused)
        override fun seek(seconds: Double) = portSeek(seconds)
        override fun setSpeed(rate: Double) = portSetSpeed(rate)
        override fun setVolume(volume: Double) = portSetVolume(volume)
        override fun stop() = portStop()
    }

    val core = AudioCore(port) { event -> onCoreEvent(event) }

    // Engine thread: mpv and what it plays.
    private var mpv: MPVLib? = null
    private var mpvVersion: String? = null
    private var ownershipToken: Any? = null
    internal val tracks = mutableMapOf<String, AudioTrack>()
    private val entryTracks = mutableMapOf<Long, String>()
    private var nextEntryId: Long? = null
    private var currentHeaders: Map<String, String> = emptyMap()
    private val fastSeek = AudioFastSeek { mpv?.setPropertyString(AudioFastSeek.OPTION, it) }
    // How mpv reaches the track it opened last, and the one queued behind it.
    private var streamAccess: MpvStreamAccess? = null

    // What the core asked for last. The first load starts mpv after the core sent both, so they are set then.
    private var requestedSpeed = 1.0
    private var requestedVolume = 1.0

    // A next track whose headers differ from the playing one's is not queued in mpv: the headers are global,
    // so it loads when the playing one ends, and the idle in between is not an end. Nor is one set once the file is
    // over in mpv, its end still to be read here: mpv would never start it. One that seeks another way waits here too,
    // until the playing one is open (AudioFastSeek).
    private var deferredNext: AudioTrack? = null
    private var awaitingDeferred = false

    private val queuedSkip = QueuedFileSkip()

    private var seekTarget: Double? = null
    private val seekTimeout = Runnable {
        if (seekTarget == null) return@Runnable
        Log.i(TAG, "No restart near the seek target in ${SEEK_DONE_TIMEOUT_MS / 1000} s, taking the seek as done")
        seekTarget = null
        core.onSeekDone(arrived = false)
    }

    private var clockRunning = false
    private var lastTickAt = 0L
    private val tick = Runnable { onClock() }
    private var pausedAt: Long? = null
    private var wasPlaying = false
    private var publishedTrackId: String? = null
    private var released = false

    // Main thread: the media session and the notification.
    private var controller: MediaPlaybackController? = null

    // Read on the main thread by the controller, written on the engine thread.
    private class Snapshot(
        val playing: Boolean = false,
        val buffering: Boolean = false,
        val position: Double = 0.0,
        val duration: Double = 0.0,
        val rate: Double = 1.0,
        val nowPlaying: NowPlayingInfo? = null,
        val network: Boolean = false,
        // The interruption pauses carried out when this was taken: one asked since is still on its way.
        val interruptionPauses: Long = 0,
    )

    @Volatile private var snapshot = Snapshot()

    // Interruption pauses (a focus lost or refused, headphones unplugged): counted on the main thread when asked,
    // on the engine thread when carried out.
    private var interruptionPausesAsked = 0L
    private var interruptionPausesDone = 0L

    @Volatile private var kind = "music"

    @Volatile private var skipBack = 10.0

    @Volatile private var skipForward = 30.0

    @Volatile private var nowPlayingOverride: Pair<String?, NowPlayingInfo>? = null

    /** Debug builds only (AudioEngineProbe): every mpv position, and mpv's info log. Set before the first load. */
    internal var debugPositions: ((Double) -> Unit)? = null
    internal var debugLog: ((String, String) -> Unit)? = null

    // What JS reads synchronously (getSnapshot), written on the engine thread.
    @Volatile private var published: Map<String, Any?>? = null

    /** Runs [work] on the engine thread, where the core lives. */
    fun perform(work: (AudioCore) -> Unit) {
        handler.post {
            if (released) return@post
            work(core)
            // A command can change what JS reads (the next track, the rate, the timer) with no event to say so.
            scheduleSync()
        }
    }

    /** What the engine last published; null before the first load. */
    fun snapshot(): Map<String, Any?>? = published

    private fun publish() {
        if (core.trackId == null) return
        published = mapOf(
            "trackId" to core.trackId,
            "nextTrackId" to core.nextTrackId,
            "state" to core.state.name.lowercase(),
            "playWhenReady" to core.playWhenReady,
            "positionSeconds" to core.positionSeconds,
            "durationSeconds" to core.durationSeconds,
            "rate" to core.rate,
            "sleepTimerRemainingMs" to core.sleepTimerRemainingMs?.toDouble(),
        )
    }

    // MARK: - Settings from the app

    /** [kind] is "music" or "book": a book gets jump controls and speech focus. */
    fun setRemoteControls(kind: String, skipBackSeconds: Double, skipForwardSeconds: Double, askPlayAfterPausedMs: Long?) {
        this.kind = kind
        skipBack = skipBackSeconds
        skipForward = skipForwardSeconds
        // Music then a book on the same session: a focus held as music is asked for again as speech.
        mainHandler.post { controller?.refreshAudioFocus() }
        handler.post {
            core.setAskPlayAfterPausedMs(askPlayAfterPausedMs)
            sync()
        }
    }

    /** What the lock screen shows for the playing track (a book shows its chapter); a new track clears it. */
    fun setNowPlaying(title: String, artist: String?, album: String?, artworkUrl: String?, artworkHeaders: Map<String, String>?) {
        handler.post {
            nowPlayingOverride = core.trackId to NowPlayingInfo(title, artist, album, artworkUrl, artworkHeaders)
            sync(metadata = true)
        }
    }

    fun release() {
        handler.post {
            if (released) return@post
            core.stop(AudioCause.APP)
            released = true
            stopClock()
            handler.removeCallbacks(seekTimeout)
            val lib = mpv
            mpv = null
            lib?.let {
                it.removeObserver(this)
                runCatching { it.command(arrayOf("stop")) }
            }
            releaseOwnership()
            // The session goes before the destroy, which waits for mpv's threads: no lock screen command meanwhile.
            mainHandler.post { releaseController() }
            // Not destroyed, the handle keeps its mpv core and threads until the process ends. After the ownership
            // is given back, as for a video: a destroy that hangs costs this handle, never the next player.
            lib?.let { runCatching { it.destroy() }.onFailure { e -> Log.w(TAG, "mpv destroy failed: ${e.message}") } }
            thread?.quitSafely()
        }
    }

    // MARK: - The port, called by the core on the engine thread

    private fun portLoad(track: AudioTrack, startSeconds: Double, paused: Boolean) {
        tracks.clear()
        tracks[track.id] = track
        // Only another track clears what the app set: the same one opened again (after a stop, an end or an
        // error) keeps its chapter title.
        if (nowPlayingOverride?.first != track.id) nowPlayingOverride = null
        if (player != null) {
            player.load(track, startSeconds, paused)
        } else if (!loadInMpv(track, startSeconds, paused)) {
            return
        }
        mainHandler.post { startController() }
    }

    private fun portSetNext(track: AudioTrack?) {
        // The one playing and the one opening: a long queue would leave every track it armed here.
        tracks.keys.retainAll(setOfNotNull(core.trackId, core.advancingTrackId))
        track?.let { tracks[it.id] = it }
        if (player != null) return player.setNext(track)
        val lib = mpv ?: return
        val seeksAsSet = fastSeek.queue(track?.fastSeek)
        deferredNext = null
        nextEntryId?.let { id -> indexOfEntry(id)?.let { lib.command(arrayOf("playlist-remove", it.toString())) } }
        nextEntryId = null
        if (track == null) return
        val access = AudioMpv.accessForNext(track, streamAccess, currentHeaders, seeksAsSet, playlist())
        if (access == null) {
            deferredNext = track
            return
        }
        lib.command(loadfileCommand(access.address(track.url), "append", null, mpvVersion))
        val count = lib.getPropertyInt("playlist-count") ?: return
        val id = lib.getPropertyInt("playlist/${count - 1}/id")?.toLong() ?: return
        entryTracks[id] = track.id
        nextEntryId = id
    }

    private fun portSetPaused(paused: Boolean) {
        if (player != null) return player.setPaused(paused)
        mpv?.setPropertyBoolean("pause", paused)
    }

    private fun portSeek(seconds: Double) {
        if (player != null) return player.seek(seconds)
        val lib = mpv ?: return
        seekTarget = seconds
        handler.removeCallbacks(seekTimeout)
        handler.postDelayed(seekTimeout, SEEK_DONE_TIMEOUT_MS)
        lib.command(arrayOf("seek", seconds.toString(), "absolute"))
    }

    private fun portSetSpeed(rate: Double) {
        requestedSpeed = rate
        if (player != null) return player.setSpeed(rate)
        mpv?.setPropertyDouble("speed", rate)
    }

    private fun portSetVolume(volume: Double) {
        requestedVolume = volume
        if (player != null) return player.setVolume(volume)
        mpv?.setPropertyDouble("volume", AudioMpv.volume(volume))
    }

    private fun portStop() {
        if (player != null) {
            player.stop()
        } else {
            mpv?.command(arrayOf("stop"))
        }
        closeStreamAccess()
        entryTracks.clear()
        nextEntryId = null
        deferredNext = null
        awaitingDeferred = false
        seekTarget = null
        handler.removeCallbacks(seekTimeout)
        releaseOwnership()
        mainHandler.post { releaseController() }
    }

    // MARK: - mpv

    /** False when the load cannot happen: the core is told through the usual signals. */
    private fun loadInMpv(track: AudioTrack, startSeconds: Double, paused: Boolean): Boolean {
        if (!claimMpv()) {
            Log.i(TAG, "A video holds mpv, the audio load is refused")
            handler.post {
                core.onFileStarted(track.id)
                core.onEndFile(false, BUSY)
            }
            return false
        }
        val lib = mpv ?: startMpv() ?: run {
            releaseOwnership()
            handler.post {
                core.onFileStarted(track.id)
                core.onEndFile(false, "mpv did not start")
            }
            return false
        }
        entryTracks.clear()
        nextEntryId = null
        deferredNext = null
        awaitingDeferred = false
        queuedSkip.reset()
        seekTarget = null
        handler.removeCallbacks(seekTimeout)
        openInMpv(lib, track, startSeconds, paused)
        return true
    }

    private fun openInMpv(lib: MPVLib, track: AudioTrack, startSeconds: Double, paused: Boolean?) {
        val access = MpvStreamAccess.forAudio(track.url, track.headers)
        val replaced = streamAccess
        streamAccess = access
        currentHeaders = track.headers
        updateHttpHeaders(lib, access.headers.orEmpty())
        paused?.let { lib.setPropertyBoolean("pause", it) }
        fastSeek.load(track.fastSeek)
        // The start is an option of this file: as a global property it would also apply to the next one.
        val options = if (startSeconds > 0) "start=$startSeconds" else null
        lib.command(loadfileCommand(access.address(track.url), "replace", options, mpvVersion))
        replaced?.close()
        val id = lib.getPropertyInt("playlist/0/id")?.toLong()
        if (id != null) entryTracks[id] = track.id else Log.w(TAG, "No playlist entry id after loadfile")
    }

    private fun closeStreamAccess() {
        streamAccess?.close()
        streamAccess = null
    }

    private fun claimMpv(): Boolean {
        if (ownershipToken != null) return true
        val token = Any()
        if (!MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, token) { handler.post { onPreempted(token) } }) return false
        ownershipToken = token
        return true
    }

    private fun releaseOwnership() {
        ownershipToken?.let(MpvOwnership::release)
        ownershipToken = null
    }

    /** A video asked for mpv: the music stops and gives it up. */
    private fun onPreempted(token: Any) {
        if (ownershipToken !== token) return
        Log.i(TAG, "A video takes mpv, stopping the audio")
        core.stop(AudioCause.INTERRUPTION)
        if (ownershipToken === token) releaseOwnership()
    }

    private fun startMpv(): MPVLib? {
        val lib = try {
            MPVLib.create(context)
        } catch (e: Exception) {
            Log.e(TAG, "mpv did not start for audio: ${e.message}")
            return null
        }
        return try {
            configureMpv(lib)
            mpv = lib
            lib
        } catch (e: Exception) {
            Log.e(TAG, "mpv did not start for audio: ${e.message}")
            // Created but not started: destroyed, or it keeps its native core until the process ends.
            runCatching { lib.destroy() }
            null
        }
    }

    private fun configureMpv(lib: MPVLib) {
        // No picture: no video track, no output, no cover art shown as video.
        lib.setOptionString("vid", "no")
        lib.setOptionString("vo", "null")
        lib.setOptionString("audio-display", "no")
        lib.setOptionString("force-window", "no")
        lib.setOptionString("idle", "yes")
        lib.setOptionString("keep-open", "no")
        // The next track plays without a gap and opens ahead of time.
        lib.setOptionString("gapless-audio", "weak")
        lib.setOptionString("prefetch-playlist", "yes")
        lib.setOptionString("audio-pitch-correction", "yes")
        AudioMpv.cacheOptions.forEach { (name, value) -> lib.setOptionString(name, value) }
        MpvTrustAnchors.exportThen({
            MpvTrustAnchors.write(context.noBackupFilesDir, MpvTrustAnchors::androidCertificates) { Log.w(TAG, it) }
        }, { Log.w(TAG, it) }) { caFile ->
            applyMpvTlsOptions(caFile?.path, lib::setOptionString) { Log.w(TAG, it) }
        }
        debugLog?.let { log -> lib.observeLog("info") { module, _, text -> handler.post { log(module, text.trim()) } } }
        lib.initialize()
        lib.setPropertyDouble("speed", requestedSpeed)
        lib.setPropertyDouble("volume", AudioMpv.volume(requestedVolume))
        lib.addObserver(this)
        lib.observeProperty("time-pos", MPVLayerRenderer.MPV_FORMAT_DOUBLE)
        lib.observeProperty("paused-for-cache", MPVLayerRenderer.MPV_FORMAT_FLAG)
        mpvVersion = lib.getPropertyString("mpv-version")
        Log.i(TAG, "mpv started for audio ($mpvVersion)")
    }

    /** Same encoding as the video player: a comma separated string list, cleared first. */
    private fun updateHttpHeaders(lib: MPVLib, headers: Map<String, String>) {
        lib.setPropertyString("http-header-fields", "")
        if (headers.isEmpty()) return
        lib.setPropertyString("http-header-fields", headers.entries.joinToString(",") { "${it.key}: ${it.value}" })
    }

    private fun indexOfEntry(id: Long): Int? = playlist()?.indexOfFirst { it.optLong("id") == id }?.takeIf { it >= 0 }

    private fun playingEntryId(): Long? = playlist()?.firstOrNull { it.optBoolean("playing") }?.optLong("id")

    private fun playlist() = try {
        mpv?.getPropertyString("playlist")?.let { raw ->
            val entries = JSONArray(raw)
            (0 until entries.length()).map { entries.getJSONObject(it) }
        }
    } catch (e: JSONException) {
        Log.w(TAG, "Unreadable playlist: ${e.message}")
        null
    }

    // MARK: - MPVLib.EventObserver, on mpv's event thread

    override fun eventProperty(property: String) {}

    override fun eventProperty(property: String, value: Long) {}

    override fun eventProperty(property: String, value: String) {}

    override fun eventProperty(property: String, value: Boolean) {
        if (property == "paused-for-cache") handler.post { core.onBuffering(value) }
    }

    override fun eventProperty(property: String, value: Double) {
        if (property == "time-pos") {
            handler.post {
                debugPositions?.invoke(value)
                if (!queuedSkip.active) core.onPosition(value)
            }
        }
    }

    override fun event(eventId: Int) {
        handler.post {
            if (queuedSkip.active) return@post
            when (eventId) {
                MPVLib.MPV_EVENT_START_FILE -> onStartFile()
                MPVLib.MPV_EVENT_FILE_LOADED -> {
                    fastSeek.loaded()
                    // One held until this file was open; it stays held when something else keeps it.
                    deferredNext?.let(::portSetNext)
                    val trackId = playingEntryId()?.let(entryTracks::get) ?: core.trackId ?: return@post
                    core.onFileLoaded(trackId, mpv?.getPropertyDouble("duration") ?: 0.0)
                }
                MPVLib.MPV_EVENT_PLAYBACK_RESTART -> onRestart()
                // The idle between a track and the one loaded after it is no end.
                MPVLib.MPV_EVENT_IDLE -> if (!awaitingDeferred) core.onIdle()
            }
        }
    }

    override fun eventEndFile(reason: Int, error: Int) {
        handler.post {
            if (queuedSkip.endsHere()) return@post
            when (reason) {
                MPVLib.MPV_END_FILE_REASON_EOF -> onEof()
                MPVLib.MPV_END_FILE_REASON_ERROR -> core.onEndFile(false, errorMessage(error))
                // A stop, a quit or a replace was asked for: the core already knows.
            }
        }
    }

    private fun onStartFile() {
        val entry = playingEntryId()
        if (entry != null && entry == nextEntryId) nextEntryId = null
        awaitingDeferred = false
        fastSeek.started()
        core.onFileStarted(entry?.let(entryTracks::get) ?: core.nextTrackId ?: core.trackId ?: return)
    }

    private fun onEof() {
        fastSeek.closed()
        val deferred = deferredNext
        val nextQueued = nextEntryId != null
        // Loading already, this end is the one of a file a load replaced: the core drops it.
        val wasLoading = core.state == AudioState.LOADING
        core.onEndFile(true)
        // Cut: the core opened the same file again.
        if (!wasLoading && core.state == AudioState.LOADING) queuedSkip.fileCut(nextQueued)
        // The queued next track is now the one opening: a setNext from here on queues the one after it.
        if (core.advancingTrackId != null) nextEntryId = null
        if (deferred == null || core.advancingTrackId != deferred.id) return
        val lib = mpv ?: return
        deferredNext = null
        awaitingDeferred = true
        openInMpv(lib, deferred, 0.0, null)
    }

    private fun onRestart() {
        val target = seekTarget
        var landed: Double? = null
        if (target != null) {
            landed = mpv?.getPropertyDouble("time-pos")
            if (landed != null && abs(landed - target) > SEEK_LANDED_TOLERANCE_SECONDS) return
            seekTarget = null
            handler.removeCallbacks(seekTimeout)
        }
        core.onSeekDone(at = landed)
    }

    // MARK: - Events, the clock and what the session reads

    private fun onCoreEvent(event: AudioEvent) {
        // What the app set ends with its track: once another one plays, opening the first again shows its own title.
        if (event is AudioEvent.Advanced && nowPlayingOverride?.first != event.toTrackId) nowPlayingOverride = null
        // Nothing is queued any more: a play from here opens the track again.
        if (event is AudioEvent.Ended || event is AudioEvent.Error) closeStreamAccess()
        emit(event)
        scheduleSync()
    }

    private val syncRunnable = Runnable { sync() }

    private fun scheduleSync() {
        handler.removeCallbacks(syncRunnable)
        handler.post(syncRunnable)
    }

    private fun sync(metadata: Boolean = false) {
        if (released) return
        val playing = core.playWhenReady
        if (playing != wasPlaying) {
            pausedAt = if (playing) null else SystemClock.elapsedRealtime()
            wasPlaying = playing
        } else if (!playing && pausedAt == null && core.trackId != null) {
            // Loaded paused: paused from then on, so a play long after is asked of the app like any other.
            pausedAt = SystemClock.elapsedRealtime()
        }
        if (playing) startClock() else stopClock()

        val trackId = core.trackId
        val track = trackId?.let(tracks::get)
        val override = nowPlayingOverride?.takeIf { it.first == trackId }?.second
        snapshot = Snapshot(
            playing = playing,
            buffering = core.state == AudioState.LOADING || core.state == AudioState.BUFFERING,
            position = core.positionSeconds,
            duration = core.durationSeconds,
            rate = core.rate,
            nowPlaying = override ?: track?.let {
                NowPlayingInfo(it.title, it.artist, it.album, it.artworkUrl, it.artworkHeaders)
            },
            network = track?.url?.startsWith("http") == true,
            interruptionPauses = interruptionPausesDone,
        )
        publish()
        val trackChanged = trackId != publishedTrackId
        publishedTrackId = trackId
        mainHandler.post {
            val session = controller ?: return@post
            if (metadata || trackChanged) session.updateMetadata()
            session.updatePlaybackState()
        }
    }

    /** The native 1 s clock: it runs only while play is asked, so a pause wakes nothing. */
    private fun startClock() {
        if (clockRunning) return
        clockRunning = true
        lastTickAt = SystemClock.elapsedRealtime()
        handler.postDelayed(tick, TICK_MS)
    }

    private fun stopClock() {
        clockRunning = false
        handler.removeCallbacks(tick)
    }

    private fun onClock() {
        if (!clockRunning) return
        val now = SystemClock.elapsedRealtime()
        val elapsed = now - lastTickAt
        lastTickAt = now
        core.onTick(elapsed)
        publish()
        snapshot = Snapshot(
            snapshot.playing, snapshot.buffering, core.positionSeconds, core.durationSeconds, core.rate,
            snapshot.nowPlaying, snapshot.network, snapshot.interruptionPauses,
        )
        mainHandler.post { controller?.onPositionTick() }
        if (clockRunning) handler.postDelayed(tick, TICK_MS)
    }

    private fun startController() {
        if (controller != null || released) return
        controller = MediaPlaybackController(context, this, SESSION_TAG).also { it.start() }
    }

    private fun releaseController() {
        controller?.release()
        controller = null
    }

    // MARK: - MediaPlaybackTarget, read and called on the main thread

    override val isPlaying get() = snapshot.playing
    override val isBuffering get() = snapshot.buffering
    override val positionSeconds get() = snapshot.position
    override val durationSeconds get() = snapshot.duration
    override val playbackSpeed get() = snapshot.rate
    override val nowPlaying get() = snapshot.nowPlaying
    override val isNetworkSource get() = snapshot.network
    override val seekForwardSeconds get() = skipForward
    override val seekBackSeconds get() = skipBack
    override val canSkipToNext get() = true
    override val canSkipToPrevious get() = true
    override val keepsServiceAfterTaskRemoved get() = true
    override val jumpControls get() = kind == "book"
    override val trackControls get() = kind != "book"
    override val focusContentType
        get() = if (kind == "book") AudioAttributes.CONTENT_TYPE_SPEECH else AudioAttributes.CONTENT_TYPE_MUSIC
    override val pauseInFlight get() = snapshot.interruptionPauses < interruptionPausesAsked

    override fun play() {
        sessionCommand {
            val pausedFor = pausedAt?.let { SystemClock.elapsedRealtime() - it } ?: 0L
            core.remote(RemoteCommand.PLAY, pausedForMs = pausedFor)
        }
    }

    override fun pause() {
        sessionCommand { core.remote(RemoteCommand.PAUSE) }
    }

    override fun seekTo(seconds: Double) {
        sessionCommand { core.remote(RemoteCommand.SEEK, seconds) }
    }

    override fun seekBy(seconds: Double) {
        sessionCommand {
            if (seconds >= 0) core.remote(RemoteCommand.SKIP_FORWARD, seconds) else core.remote(RemoteCommand.SKIP_BACK, -seconds)
        }
    }

    override fun skipToNext() {
        sessionCommand { core.remote(RemoteCommand.NEXT) }
    }

    override fun skipToPrevious() {
        sessionCommand { core.remote(RemoteCommand.PREVIOUS) }
    }

    override fun stop() {
        sessionCommand { core.stop(AudioCause.REMOTE) }
    }

    override fun pauseForInterruption() {
        interruptionPausesAsked++
        sessionCommand {
            core.interruption(began = true)
            interruptionPausesDone++
            // Published even when the core was paused already and has nothing to say: the wait ends on it.
            scheduleSync()
        }
    }

    override fun resumeAfterInterruption() {
        sessionCommand { core.interruption(began = false, shouldResume = true) }
    }

    // A command the session hands over after the release finds no engine: it would open mpv again and keep it from
    // the next video.
    private fun sessionCommand(work: () -> Unit) {
        handler.post { if (!released) work() }
    }
}
