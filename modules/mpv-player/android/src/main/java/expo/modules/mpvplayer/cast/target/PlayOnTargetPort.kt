package expo.modules.mpvplayer.cast.target

import android.os.SystemClock
import expo.modules.mpvplayer.cast.playback.PlayOnAction
import expo.modules.mpvplayer.nativeplayer.PlayerConstants

/**
 * The Jellyfin clients JS lists, as targets. Nothing is dialled: JS talks to the device through the server, so a
 * connection is up as soon as it is asked for, and an end is this phone's alone unless a stop is asked. Main thread only.
 */
class PlayOnTargetPort(private val clock: () -> Long = { SystemClock.elapsedRealtime() }) : TargetPort {
    private var events: TargetPortEvents? = null
    private var known: List<TargetDevice> = emptyList()

    /** The device the session is with. */
    var current: TargetDevice? = null
        private set(value) {
            field = value
            volume = null
            muted = false
            volumeAskedAt = null
        }

    /** The device's level, or the one asked of it since; null until it says one. */
    private var volume: Double? = null
    private var muted = false

    /** When a level was asked that JS has not said back yet. */
    private var volumeAskedAt: Long? = null

    private var discovering = false

    /**
     * Where the actions go, once JS listens: the Cast module in place; the id is the device's. One set while someone
     * already looks is told so: a JS reload keeps the port, and its discovery, which would otherwise never be said
     * again.
     */
    var onAction: ((String?, PlayOnAction) -> Unit)? = null
        set(value) {
            field = value
            if (discovering) value?.invoke(null, PlayOnAction.Discover(true))
        }

    fun send(deviceId: String?, action: PlayOnAction) {
        onAction?.invoke(deviceId, action)
    }

    fun setDevices(devices: List<TargetDevice>) {
        known = devices
        events?.devicesChanged(devices)
    }

    /**
     * What the device reports of its volume; nothing for a device that is not the target. JS says each level asked back
     * in turn: one asked before the last is no news, and would have the next press start from it.
     */
    fun volumeReported(deviceId: String, level: Double, muted: Boolean) {
        if (current?.id != deviceId) return
        val late = volumeAskedAt?.let { clock() - it < PlayerConstants.PLAY_ON_VOLUME_ECHO_MS } == true && level != volume
        if (!late) {
            volume = level
            volumeAskedAt = null
        }
        this.muted = muted
        events?.volumeChanged(volume ?: level, muted)
    }

    /** JS lost the device: its session ends, with [error] or as if the user had ended it. */
    fun endSession(deviceId: String, error: String?) {
        current?.takeIf { it.id == deviceId }?.let { end(it, error) }
    }

    /** Another kind of session took over on its own: this one goes without a word. */
    fun drop() {
        current = null
    }

    override fun start(events: TargetPortEvents) {
        this.events = events
        events.devicesChanged(known)
    }

    override fun stop() {
        current = null
        events = null
    }

    override fun devices(): List<TargetDevice> = known

    override fun startDiscovery() {
        if (discovering) return
        discovering = true
        send(null, PlayOnAction.Discover(true))
    }

    override fun stopDiscovery() {
        if (!discovering) return
        discovering = false
        send(null, PlayOnAction.Discover(false))
    }

    // The device left keeps playing.
    override fun connect(device: TargetDevice) {
        // Gone while a switch waited for the Cast session's end.
        if (known.none { it.id == device.id }) {
            events?.sessionEvent("startFailed", device, DEVICE_GONE)
            return
        }
        current?.takeIf { it.id != device.id }?.let { end(it, null) }
        current = device
        events?.sessionEvent("starting", device, null)
        events?.sessionEvent("started", device, null)
    }

    override fun disconnect(stopPlayback: Boolean) {
        val device = current
        if (device == null) {
            events?.sessionEvent("ended", null, null)
            return
        }
        if (stopPlayback) send(device.id, PlayOnAction.Stop)
        end(device, null)
    }

    override fun setVolume(level: Double) {
        val device = current ?: return
        send(device.id, PlayOnAction.Volume(level))
        if (volume == null) return
        volume = level
        volumeAskedAt = clock()
        events?.volumeChanged(level, muted)
    }

    override fun setMuted(muted: Boolean) {
        current?.let { send(it.id, PlayOnAction.Mute(muted)) }
    }

    private fun end(device: TargetDevice, error: String?) {
        current = null
        events?.sessionEvent("ending", device, null)
        events?.sessionEvent("ended", device, error)
    }

    companion object {
        const val DEVICE_GONE = "The device is no longer listed"

        /** One for the process, like the hub: a session outlives a JS reload. */
        val shared = PlayOnTargetPort()
    }
}
