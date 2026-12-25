package expo.modules.mpvplayer.cast.target

/** Hears the target state and the receivers through the hub. */
interface RemoteTargetListener {
    fun targetChanged(snapshot: RemoteTargetSnapshot)
    fun devicesChanged(devices: List<TargetDevice>)

    /** A Stop waits for the server to have [device]'s receiver stop: the module asks JS to look for it there. */
    fun receiverStopping(device: TargetDevice) = Unit
}

/**
 * Where playback goes, for the whole process: the module publishes it to JS, and native callers (the
 * debug probe) read and drive it without JS in between. The hub reaches the receivers through one
 * port at a time. Main thread only; [snapshot] and [devices] can be read from any thread.
 */
class RemoteTargetHub {
    private var machine = RemoteTargetMachine()
    private val listeners = mutableListOf<RemoteTargetListener>()
    private var port: TargetPort? = null
    // Discovery runs while anyone still asks for it: each owner releases only its own request.
    private val discoveryOwners = mutableSetOf<String>()

    @Volatile
    var snapshot: RemoteTargetSnapshot = RemoteTargetSnapshot.NONE
        private set

    @Volatile
    var devices: List<TargetDevice> = emptyList()
        private set

    /**
     * True after a disconnect that asked to keep the receiver playing, until a connection after its end; the module
     * marks the end it brings. The receiver keeps playing only when this session joined it: the session that
     * launched the receiver app stops it at its end whatever it asks, on both SDKs (bench, 04/11).
     */
    @Volatile
    var disconnectedWithoutStop = false
        private set
    // The receiver that disconnect left, until its end comes: a connection back to it meanwhile leaves the mark to
    // that end, since the receiver may still play the session it ends; one to another receiver ends it with a stop.
    private var endWithoutStopFrom: String? = null

    var log: (String) -> Unit = {}

    /** The main loop's timers, set at install; without them a connection has no bound. */
    var schedule: ((Long, () -> Unit) -> (() -> Unit))? = null
    // The receiver whose connection the bound watches, and how to call the bound off.
    private var boundFor: String? = null
    private var cancelBound: (() -> Unit)? = null
    // While the hub gives a connection up, the port's end waits for the cause, so both land as one change.
    private var givingUp = false

    /** The same port again does nothing, so every JS reload can install it. */
    fun install(port: TargetPort) {
        if (port === this.port) return
        this.port?.stop()
        this.port = port
        // A target the old port reported means nothing to the new one.
        machine = RemoteTargetMachine()
        publish()
        updateDevices(emptyList())
        // The hub lists only what the port reports: the Android port lists none until it is asked to look, the
        // iOS port reports the SDK's list from its start.
        port.start(eventsFor(port))
        if (discoveryOwners.isNotEmpty()) port.startDiscovery()
    }

    /** A new listener hears changes from now on; it reads [snapshot] and [devices] for the present. */
    fun addListener(listener: RemoteTargetListener): () -> Unit {
        listeners += listener
        return { listeners.remove(listener) }
    }

    /** False, with nothing changed, when the port does not know the device. */
    fun connect(deviceId: String): Boolean {
        val port = this.port ?: return false
        val device = port.devices().firstOrNull { it.id == deviceId } ?: return false
        if (endWithoutStopFrom != deviceId) {
            disconnectedWithoutStop = false
            endWithoutStopFrom = null
        }
        val current = snapshot
        val held = current.target?.id == deviceId && (current.phase == TargetPhase.CONNECTING || current.phase == TargetPhase.CONNECTED)
        // The receiver already there asks nothing, unless a switch is taking its session away.
        if (held && !machine.isSwitching) return true
        // Announced before the port is asked: its first event can come back inside connect.
        if (machine.connectRequested(device)) publish()
        // Each request gets the whole bound: one made while another receiver still connects restarts it.
        boundFor = null
        boundConnection(machine.snapshot)
        // While another device is connected, the port ends that session before this one starts: the
        // Android SDK does it on route selection, the iOS port asks for it.
        port.connect(device)
        return true
    }

    /** The state follows the port's events, ending then ended, not this call. */
    fun disconnect(stopPlayback: Boolean) {
        disconnectedWithoutStop = !stopPlayback
        endWithoutStopFrom = if (stopPlayback) null else snapshot.target?.id
        machine.disconnectRequested()
        port?.disconnect(stopPlayback)
    }

    /** Bounded to 0..1, and only for a connected receiver: the state follows what the SDK reports back. */
    fun setVolume(level: Double) {
        if (snapshot.phase != TargetPhase.CONNECTED) return
        port?.setVolume(level.coerceIn(0.0, 1.0))
    }

    fun setMuted(muted: Boolean) {
        if (snapshot.phase != TargetPhase.CONNECTED) return
        port?.setMuted(muted)
    }

    /** JS read the stop of [deviceId]'s receiver on the server: a Stop waiting for it closes the receiver app. */
    fun receiverStopReported(deviceId: String) {
        port?.receiverStopReported(deviceId)
    }

    fun clearFailure() {
        if (machine.clearFailure()) publish()
    }

    /** Whether the receiver plays something, from each media status: an end once it plays nothing is no failure. */
    fun mediaChanged(playing: Boolean) = machine.mediaChanged(playing)

    /** [owner] names who asks ([APP_DISCOVERY], [PROBE_DISCOVERY]); asking twice still takes one stop. */
    fun startDiscovery(owner: String) {
        if (discoveryOwners.add(owner) && discoveryOwners.size == 1) port?.startDiscovery()
    }

    fun stopDiscovery(owner: String) {
        if (discoveryOwners.remove(owner) && discoveryOwners.isEmpty()) port?.stopDiscovery()
    }

    /** A scan keeps the route selector it started with: after a receiver change, one in progress starts again. */
    fun restartDiscovery() {
        if (discoveryOwners.isEmpty()) return
        port?.stopDiscovery()
        port?.startDiscovery()
    }

    // Each port gets its own events: one replaced, or stopped late, is no longer heard.
    private fun eventsFor(port: TargetPort) = object : TargetPortEvents {
        override fun sessionEvent(event: String, device: TargetDevice?, error: String?) =
            sessionEvent(event, device, error, null)

        override fun sessionEvent(event: String, device: TargetDevice?, error: String?, code: Int?) {
            if (this@RemoteTargetHub.port !== port) return
            // The sheet reads a cause by its family; the SDK's own text is for the log.
            if (error != null) log("Cast session $event: $error")
            // A session the SDK starts on its own, from its dialog, is a new connection too; a session the SDK
            // kept, or one that came back, is no end of that disconnect any more.
            if (event == "starting" || event == "endRefused" || event == "resumed") {
                disconnectedWithoutStop = false
                endWithoutStopFrom = null
            }
            if (event == "ended" || event == "startFailed") endWithoutStopFrom = null
            if (machine.sessionEvent(event, device, error, code)) publish()
        }

        override fun volumeChanged(level: Double, muted: Boolean) = volumeChanged(level, muted, deviceMuted = false)

        override fun volumeChanged(level: Double, muted: Boolean, deviceMuted: Boolean) {
            if (this@RemoteTargetHub.port !== port) return
            if (machine.volumeChanged(level, muted, deviceMuted)) publish()
        }

        override fun devicesChanged(devices: List<TargetDevice>) {
            if (this@RemoteTargetHub.port === port) updateDevices(devices)
        }

        override fun receiverStopping(device: TargetDevice) {
            if (this@RemoteTargetHub.port === port) listeners.toList().forEach { it.receiverStopping(device) }
        }
    }

    private fun publish() {
        if (givingUp) return
        val next = machine.snapshot
        boundConnection(next)
        if (next == snapshot) return
        snapshot = next
        listeners.toList().forEach { it.targetChanged(next) }
    }

    // A connection the SDK leaves without an answer read Connecting for good: a TV gone at the touch (bench, 02/12). The
    // bound runs from the request, or from the end a switch waited for, until the state leaves Connecting; a session
    // reconnecting is the SDK's own to bring back or end.
    private fun boundConnection(next: RemoteTargetSnapshot) {
        val target = next.target?.takeIf { next.phase == TargetPhase.CONNECTING && !next.reconnecting }
        if (target?.id == boundFor) return
        cancelBound?.invoke()
        cancelBound = null
        boundFor = target?.id
        if (target == null) return
        cancelBound = schedule?.invoke(RemoteTargetConstants.CONNECT_TIMEOUT_MS) { giveUp(target) }
    }

    // Ended with a stop, so a launch that comes up later closes at once: nothing plays on that TV behind the phone.
    private fun giveUp(target: RemoteTarget) {
        cancelBound = null
        boundFor = null
        log("Cast session startFailed: $CONNECT_TIMED_OUT")
        givingUp = true
        try {
            disconnect(stopPlayback = true)
        } finally {
            givingUp = false
        }
        // A session the SDK already held ends in its own time, or not at all: only an end the port gave at once makes
        // this a failure, otherwise the state follows the port's events.
        if (machine.snapshot.phase == TargetPhase.NONE) {
            machine.sessionEvent("startFailed", TargetDevice(target.id, target.name), CONNECT_TIMED_OUT)
        }
        publish()
    }

    private fun updateDevices(next: List<TargetDevice>) {
        if (next == devices) return
        devices = next
        listeners.toList().forEach { it.devicesChanged(next) }
    }

    companion object {
        val shared = RemoteTargetHub()

        /** The app's own request: the module, for JS and its foreground pauses. */
        const val APP_DISCOVERY = "app"

        /** The debug probe's. */
        const val PROBE_DISCOVERY = "probe"

        /** The output sheet's, while it is open. */
        const val SHEET_DISCOVERY = "sheet"

        /** The cause of a connection given up for want of an answer; the sheet reads it as a failed connection. */
        const val CONNECT_TIMED_OUT = "The receiver never answered the connection"
    }
}
