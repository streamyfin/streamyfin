package expo.modules.mpvplayer

import android.content.Context
import android.util.Log
import dev.jdtech.mpv.MPVLib as LibMPV

/**
 * Per-instance wrapper around the dev.jdtech.mpv.MPVLib class.
 *
 * libmpv 1.x exposes an instance-based API: each `LibMPV.create(ctx)` returns
 * a fresh, independent handle. Each player creates its own MPVLib instance
 * (Findroid pattern), and its teardown destroys it ([tearDownMpv]).
 *
 * A handle has to be destroyed: the native side holds a global reference on
 * the Java object until `destroy()`, so the GC never reclaims it, and every
 * handle dropped without it kept its mpv core, its threads and its font
 * caches until the process ended.
 *
 * `destroy()` frees the native instance that every other call dereferences,
 * and a call can still be in flight on another thread when the teardown
 * runs (a surface size handed to a worker, an event callback). Every call
 * therefore goes through [MpvHandleGuard]: it waits for the calls in flight,
 * and turns the later ones into no-ops.
 */
class MPVLib private constructor(private val instance: LibMPV) : MpvTeardownHandle {

    private val guard = MpvHandleGuard()

    internal val subtitleScale = MpvSubtitleScale(this)

    // Wrapper-owned subset of dev.jdtech.mpv.MPVLib.EventObserver, so
    // MPVLayerRenderer implements a stable signature. libmpv 1.1 reports
    // END_FILE through eventEndFile(); MpvEventForwarder passes it on here as
    // event(MPV_EVENT_END_FILE).
    interface EventObserver {
        fun eventProperty(property: String)
        fun eventProperty(property: String, value: Long)
        fun eventProperty(property: String, value: Boolean)
        fun eventProperty(property: String, value: String)
        fun eventProperty(property: String, value: Double)
        fun event(eventId: Int)

        /** The end of a file with its reason; an observer that needs no reason reads it as [event]. */
        fun eventEndFile(reason: Int, error: Int) = event(MPV_EVENT_END_FILE)
    }

    private val observers = MpvObservers<EventObserver>()

    private val libObserver = MpvEventForwarder(observers)

    fun addObserver(observer: EventObserver) = observers.add(observer)

    override fun removeObserver(observer: EventObserver) = observers.remove(observer)

    fun initialize() = guard.use(Unit) { instance.init() }

    fun attachSurface(surface: android.view.Surface) = guard.use(Unit) { instance.attachSurface(surface) }

    override fun detachSurface() = guard.use(Unit) { instance.detachSurface() }

    override fun command(cmd: Array<String>) = guard.use(Unit) { instance.command(cmd) }

    /** mpv's error code, or MPV_ERROR_UNINITIALIZED once the handle is destroyed. */
    override fun setOptionString(name: String, value: String): Int =
        guard.use(MPV_ERROR_UNINITIALIZED) { instance.setOptionString(name, value) }

    fun getPropertyInt(name: String): Int? = guard.use(null) {
        try { instance.getPropertyInt(name) } catch (e: Exception) { null }
    }

    fun getPropertyDouble(name: String): Double? = guard.use(null) {
        try { instance.getPropertyDouble(name) } catch (e: Exception) { null }
    }

    fun getPropertyBoolean(name: String): Boolean? = guard.use(null) {
        try { instance.getPropertyBoolean(name) } catch (e: Exception) { null }
    }

    fun getPropertyString(name: String): String? = guard.use(null) {
        try { instance.getPropertyString(name) } catch (e: Exception) { null }
    }

    fun setPropertyInt(name: String, value: Int) = guard.use(Unit) { instance.setPropertyInt(name, value) }

    fun setPropertyDouble(name: String, value: Double) = guard.use(Unit) { instance.setPropertyDouble(name, value) }

    fun setPropertyBoolean(name: String, value: Boolean) = guard.use(Unit) { instance.setPropertyBoolean(name, value) }

    fun setPropertyString(name: String, value: String) = guard.use(Unit) { instance.setPropertyString(name, value) }

    fun observeProperty(name: String, format: Int) = guard.use(Unit) { instance.observeProperty(name, format) }

    /**
     * Frees the native mpv, once. Blocking: it waits for the calls in flight,
     * then for mpv's event thread and core to stop, so never on the main thread.
     */
    override fun destroy() {
        guard.destroy { instance.destroy() }
    }

    /** mpv's own log from [level] up, handed to [observer] as (module, level, text). */
    fun observeLog(level: String, observer: (String, Int, String) -> Unit) {
        instance.requestLogMessages(level)
        instance.addLogObserver(object : LibMPV.LogObserver {
            override fun logMessage(prefix: String, level: Int, text: String) = observer(prefix, level, text)
        })
    }

    companion object {
        /**
         * Create a fresh mpv handle. Each call returns an independent instance —
         * do not share across players. Attach exactly one [EventObserver] per
         * player via [addObserver].
         */
        fun create(context: Context): MPVLib {
            val lib = LibMPV.create(context)
                ?: throw IllegalStateException("LibMPV.create returned null")
            // Before any option or command, so none of mpv's messages reach
            // logcat: see MPV_LOG_LEVEL.
            applyMpvLogLevel(lib::requestLogMessages) { Log.w(TAG, it) }
            applyMpvYtdlOption(lib::setOptionString) { Log.w(TAG, it) }
            val wrapper = MPVLib(lib)
            // The libObserver is attached for the lifetime of this MPVLib
            // instance and forwards every LibMPV callback to our observers
            // list. Player-specific observers are added/removed via
            // addObserver/removeObserver.
            lib.addObserver(wrapper.libObserver)
            return wrapper
        }

        private const val TAG = "MPVLib"

        // MPV Event IDs (kept here so observers can reference them without
        // holding a reference to an instance).
        const val MPV_EVENT_NONE = 0
        const val MPV_EVENT_SHUTDOWN = 1
        const val MPV_EVENT_LOG_MESSAGE = 2
        const val MPV_EVENT_GET_PROPERTY_REPLY = 3
        const val MPV_EVENT_SET_PROPERTY_REPLY = 4
        const val MPV_EVENT_COMMAND_REPLY = 5
        const val MPV_EVENT_START_FILE = 6
        const val MPV_EVENT_END_FILE = 7
        const val MPV_EVENT_FILE_LOADED = 8
        const val MPV_EVENT_IDLE = 11
        const val MPV_EVENT_TICK = 14
        const val MPV_EVENT_CLIENT_MESSAGE = 16
        const val MPV_EVENT_VIDEO_RECONFIG = 17
        const val MPV_EVENT_AUDIO_RECONFIG = 18
        const val MPV_EVENT_SEEK = 20
        const val MPV_EVENT_PLAYBACK_RESTART = 21
        const val MPV_EVENT_PROPERTY_CHANGE = 22
        const val MPV_EVENT_QUEUE_OVERFLOW = 24

        // mpv_error
        const val MPV_ERROR_UNINITIALIZED = -3

        // End file reason
        const val MPV_END_FILE_REASON_EOF = 0
        const val MPV_END_FILE_REASON_STOP = 2
        const val MPV_END_FILE_REASON_QUIT = 3
        const val MPV_END_FILE_REASON_ERROR = 4
        const val MPV_END_FILE_REASON_REDIRECT = 5
    }
}

/** Forwards LibMPV callbacks to the observers of one handle. */
internal class MpvEventForwarder(
    private val observers: MpvObservers<MPVLib.EventObserver>,
) : LibMPV.EventObserver {
    override fun eventProperty(property: String) =
        observers.dispatch { it.eventProperty(property) }

    override fun eventProperty(property: String, value: Long) =
        observers.dispatch { it.eventProperty(property, value) }

    override fun eventProperty(property: String, value: Boolean) =
        observers.dispatch { it.eventProperty(property, value) }

    override fun eventProperty(property: String, value: String) =
        observers.dispatch { it.eventProperty(property, value) }

    override fun eventProperty(property: String, value: Double) =
        observers.dispatch { it.eventProperty(property, value) }

    override fun event(eventId: Int) =
        observers.dispatch { it.event(eventId) }

    // libmpv 1.1 no longer sends END_FILE through event().
    override fun eventEndFile(reason: Int, error: Int) =
        observers.dispatch { it.eventEndFile(reason, error) }
}
