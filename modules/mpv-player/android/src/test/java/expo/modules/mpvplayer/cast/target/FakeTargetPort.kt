package expo.modules.mpvplayer.cast.target

/** Stands in for the SDK: records what the hub asks, and replays the events a test hands it. */
class FakeTargetPort(
    private val atStart: List<Triple<String, TargetDevice?, String?>> = emptyList(),
    var known: List<TargetDevice> = emptyList(),
    /** Lists [known] inside startDiscovery, as the SDK port does with the routes MediaRouter already has. */
    private val listsOnDiscovery: Boolean = false,
    /** Devices whose connection the port answers at once with startFailed, as a disabled route is. */
    var refuses: Set<String> = emptySet(),
    /** Answers a disconnect with the end the SDK port reports when no session is up yet. */
    private val endsOnDisconnect: Boolean = false,
) : TargetPort {
    // Kept after stop, so a test can play a stale port talking to the hub.
    var events: TargetPortEvents? = null
    var starts = 0
    var stopped = false
    var discovering = false
    var discoveryStarts = 0
    /** Every start and stop of discovery, in order: a restart has to stop before it starts again. */
    val discoveryCalls = mutableListOf<String>()
    val connects = mutableListOf<TargetDevice>()
    val disconnects = mutableListOf<Boolean>()
    val volumes = mutableListOf<Double>()
    val mutes = mutableListOf<Boolean>()
    val stopReports = mutableListOf<String>()

    override fun start(events: TargetPortEvents) {
        this.events = events
        starts += 1
        atStart.forEach { (event, device, error) -> events.sessionEvent(event, device, error) }
    }

    override fun stop() {
        stopped = true
    }

    override fun devices(): List<TargetDevice> = known

    override fun startDiscovery() {
        discovering = true
        discoveryStarts++
        discoveryCalls += "start"
        if (listsOnDiscovery) events?.devicesChanged(known)
    }

    override fun stopDiscovery() {
        discovering = false
        discoveryCalls += "stop"
    }

    override fun connect(device: TargetDevice) {
        connects += device
        if (device.id in refuses) events?.sessionEvent("startFailed", device, "refused")
    }

    override fun disconnect(stopPlayback: Boolean) {
        disconnects += stopPlayback
        if (endsOnDisconnect) events?.sessionEvent("ended", null, null)
    }

    override fun setVolume(level: Double) {
        volumes += level
    }

    override fun setMuted(muted: Boolean) {
        mutes += muted
    }

    override fun receiverStopReported(deviceId: String) {
        stopReports += deviceId
    }

    fun emit(event: String, device: TargetDevice?, error: String? = null) {
        events?.sessionEvent(event, device, error)
    }

    fun discover(devices: List<TargetDevice>) {
        known = devices
        events?.devicesChanged(devices)
    }
}
