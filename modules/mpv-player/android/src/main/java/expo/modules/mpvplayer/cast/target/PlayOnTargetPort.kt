package expo.modules.mpvplayer.cast.target

import expo.modules.mpvplayer.cast.playback.PlayOnAction

/**
 * The Jellyfin clients JS lists, as targets. Nothing is dialled: JS talks to the device through the server, so a
 * connection is up as soon as it is asked for, and an end is this phone's alone unless a stop is asked. Main thread only.
 */
class PlayOnTargetPort : TargetPort {
    private var events: TargetPortEvents? = null
    private var known: List<TargetDevice> = emptyList()

    /** The device the session is with. */
    var current: TargetDevice? = null
        private set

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

    /** What the device reports of its volume; nothing for a device that is not the target. */
    fun volumeReported(deviceId: String, level: Double, muted: Boolean) {
        if (current?.id == deviceId) events?.volumeChanged(level, muted)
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
        current?.let { send(it.id, PlayOnAction.Volume(level)) }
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
