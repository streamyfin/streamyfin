package expo.modules.mpvplayer.cast.target

/**
 * The hub's one port: the Cast receivers and the Play On devices, one session between them. The Play On half is there
 * from the start; the Cast half joins once there is a Cast context, or never, without Play Services. A switch between
 * the kinds ends the session first and connects once it has ended, the order RemoteTargetMachine expects of a switch.
 * Main thread only.
 */
class CombinedTargetPort(
    private val playOn: PlayOnTargetPort,
    private val schedule: (Long, () -> Unit) -> (() -> Unit),
) : TargetPort {
    private var cast: TargetPort? = null
    private var events: TargetPortEvents? = null
    private var discovering = false
    private var castDevices: List<TargetDevice> = emptyList()
    private var playOnDevices: List<TargetDevice> = emptyList()
    // The Cast receivers asked for, or whose session the SDK reports: a refused switch leaves the one that holds.
    private val castSessions = mutableSetOf<String>()
    // The device asked for while a Cast session is being ended for the other kind; the last one asked wins.
    private var pending: TargetDevice? = null
    // Calls off the bound on that session's end.
    private var cancelWait: (() -> Unit)? = null

    fun attachCast(port: TargetPort) {
        if (port === cast) return
        cast?.stop()
        cast = port
        castDevices = emptyList()
        castSessions.clear()
        if (events == null) return
        publishDevices()
        port.start(castEvents(port))
        if (discovering) port.startDiscovery()
    }

    override fun start(events: TargetPortEvents) {
        this.events = events
        playOn.start(playOnEvents)
        cast?.let { it.start(castEvents(it)) }
    }

    override fun stop() {
        finishLeaving()
        pending = null
        discovering = false
        castSessions.clear()
        playOn.stop()
        cast?.stop()
        events = null
    }

    override fun devices(): List<TargetDevice> = cast?.devices().orEmpty() + playOn.devices()

    override fun startDiscovery() {
        discovering = true
        playOn.startDiscovery()
        cast?.startDiscovery()
    }

    override fun stopDiscovery() {
        discovering = false
        playOn.stopDiscovery()
        cast?.stopDiscovery()
    }

    override fun connect(device: TargetDevice) {
        if (pending != null) {
            pending = device
            return
        }
        if (device.kind == TargetDevice.KIND_PLAYON) {
            if (castSessions.isEmpty()) {
                playOn.connect(device)
                return
            }
            pending = device
            cancelWait = schedule(RemoteTargetConstants.SESSION_END_WAIT_MS + RemoteTargetConstants.RECEIVER_STOP_WAIT_MS) {
                giveUpLeaving()
            }
            cast?.disconnect(stopPlayback = true)
            return
        }
        // Leaving a Play On device for a receiver: it keeps playing.
        if (playOn.current != null) playOn.disconnect(stopPlayback = false)
        castSessions += device.id
        cast?.connect(device)
    }

    override fun disconnect(stopPlayback: Boolean) {
        finishLeaving()
        pending = null
        val cast = cast
        if (cast == null || playOn.current != null) playOn.disconnect(stopPlayback) else cast.disconnect(stopPlayback)
    }

    override fun setVolume(level: Double) {
        if (playOn.current != null) playOn.setVolume(level) else cast?.setVolume(level)
    }

    override fun setMuted(muted: Boolean) {
        if (playOn.current != null) playOn.setMuted(muted) else cast?.setMuted(muted)
    }

    override fun receiverStopReported(deviceId: String) {
        cast?.receiverStopReported(deviceId)
    }

    private fun finishLeaving() {
        cancelWait?.invoke()
        cancelWait = null
    }

    // The session stays: the device asked for cannot start.
    private fun giveUpLeaving() {
        cancelWait = null
        val asked = pending ?: return
        pending = null
        events?.sessionEvent("startFailed", asked, END_NEVER_CAME)
    }

    private fun connectPending() {
        val next = pending ?: return
        finishLeaving()
        if (next.kind == TargetDevice.KIND_PLAYON) {
            pending = null
            playOn.connect(next)
            return
        }
        // Asked back to Cast while its session ended: the SDK takes the route only once its own cleanup of that
        // session has run, a main loop turn later. A disconnect meanwhile clears the request.
        schedule(0) {
            val asked = pending ?: return@schedule
            pending = null
            connect(asked)
        }
    }

    private val playOnEvents = object : TargetPortEvents {
        override fun sessionEvent(event: String, device: TargetDevice?, error: String?) {
            events?.sessionEvent(event, device, error)
        }

        override fun volumeChanged(level: Double, muted: Boolean) {
            events?.volumeChanged(level, muted)
        }

        override fun devicesChanged(devices: List<TargetDevice>) {
            playOnDevices = devices
            publishDevices()
        }
    }

    private fun publishDevices() {
        events?.devicesChanged(castDevices + playOnDevices)
    }

    private fun castEvents(port: TargetPort) = object : TargetPortEvents {
        override fun sessionEvent(event: String, device: TargetDevice?, error: String?) =
            sessionEvent(event, device, error, null)

        override fun sessionEvent(event: String, device: TargetDevice?, error: String?, code: Int?) {
            if (cast !== port) return
            when (event) {
                "ended", "startFailed" -> if (device == null) castSessions.clear() else castSessions.remove(device.id)
                else -> device?.let { castSessions += it.id }
            }
            // A session the SDK starts or resumes on its own takes the target over.
            if (pending == null && event in STARTING) playOn.drop()
            events?.sessionEvent(event, device, error, code)
            if (event in ENDED && castSessions.isEmpty()) connectPending()
        }

        override fun volumeChanged(level: Double, muted: Boolean) = volumeChanged(level, muted, deviceMuted = false)

        override fun volumeChanged(level: Double, muted: Boolean, deviceMuted: Boolean) {
            if (cast === port && playOn.current == null) events?.volumeChanged(level, muted, deviceMuted)
        }

        override fun devicesChanged(devices: List<TargetDevice>) {
            if (cast !== port) return
            castDevices = devices
            publishDevices()
        }

        override fun receiverStopping(device: TargetDevice) {
            if (cast === port) events?.receiverStopping(device)
        }
    }

    companion object {
        const val END_NEVER_CAME = "The Cast SDK never ended the session it was asked to end"

        private val STARTING = setOf("starting", "started", "resuming", "resumed")
        private val ENDED = setOf("ended", "startFailed")
    }
}
