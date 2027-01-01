package expo.modules.mpvplayer.cast.target

/**
 * A target discovery lists: a Cast receiver, or a Jellyfin client for Play On, whose [model] is the client's name.
 * [videoOut] tells a screen from a speaker, [volume] whether it has a level to set.
 */
data class TargetDevice(
    val id: String,
    val name: String,
    val model: String? = null,
    val videoOut: Boolean = true,
    val kind: String = KIND_CAST,
    // Every Cast receiver takes a volume and a mute from the sender.
    val volume: Boolean = true,
) {
    /** The CastDevice record of Cast.types.ts, which onDevicesChanged publishes. */
    fun toMap(): Map<String, Any?> =
        mapOf("deviceId" to id, "friendlyName" to name, "modelName" to model, "videoOut" to videoOut)

    companion object {
        const val KIND_CAST = "cast"
        const val KIND_PLAYON = "playon"
    }
}

/** Where playback goes: a Cast receiver or a Play On device; AirPlay has no engine yet. */
data class RemoteTarget(val kind: String, val id: String, val name: String, val volume: Boolean) {
    fun toMap(): Map<String, Any?> =
        mapOf("kind" to kind, "id" to id, "name" to name, "capabilities" to mapOf("volume" to volume))

    /** The device behind it, for one discovery no longer lists. */
    fun toDevice() = TargetDevice(id, name, kind = kind, volume = volume)

    companion object {
        fun of(device: TargetDevice) = RemoteTarget(device.kind, device.id, device.name, device.volume)

        /** The target of a Cast receiver, for a caller that holds nothing else. */
        fun cast(device: TargetDevice) = of(device)
    }
}

enum class TargetPhase(val jsName: String) {
    NONE("none"),
    CONNECTING("connecting"),
    CONNECTED("connected"),
    ENDING("ending"),
}

/** The state published to JS (RemoteTargetState in Cast.types.ts). */
data class RemoteTargetSnapshot(
    val phase: TargetPhase,
    val target: RemoteTarget?,
    val reconnecting: Boolean,
    // Why the last session ended, or why a request the port refused at once did not move the session
    // that holds; null when nothing went wrong, or when the user ended it.
    val error: String?,
    // The receiver's own volume, 0 to 1, as the SDK last reported it for this session; null before.
    val volume: Double? = null,
    val muted: Boolean = false,
    // Android: a mute set on the device itself, by another sender, which the app's stream mute cannot lift.
    // Native only: the sheet reads it, JS does not.
    val deviceMuted: Boolean = false,
    // The SDK's status code for [error], and the receiver it belongs to: null with no error, and the code
    // null as well for a refusal of the port's own.
    val errorCode: Int? = null,
    val failedTarget: RemoteTarget? = null,
    // Native only: [error] ended a session that was up, or reconnecting. A receiver lost, not a connection that
    // never took, whatever the code says.
    val lost: Boolean = false,
) {
    fun toMap(): Map<String, Any?> = mapOf(
        "state" to phase.jsName,
        "target" to target?.toMap(),
        "reconnecting" to reconnecting,
        "error" to error,
        "volume" to volume,
        "muted" to muted,
        "errorCode" to errorCode,
        "failedTarget" to failedTarget?.toMap(),
    )

    companion object {
        val NONE = RemoteTargetSnapshot(TargetPhase.NONE, null, reconnecting = false, error = null)
    }
}

/**
 * Turns the session events the module already emits (onSessionEvent) into the target state. A switch
 * ends one session before it starts the next: the old session's end, whatever status the SDK gives it
 * (2155 on Android), leads to the asked receiver, never to none. Nothing promises the old end arrives
 * first, so an end that names another receiver than the one connecting or connected leaves the state
 * alone. No state ever pairs one device's id with another's name. Pure: the hub feeds it and publishes
 * what changed.
 */
class RemoteTargetMachine {
    var snapshot: RemoteTargetSnapshot = RemoteTargetSnapshot.NONE
        private set

    // The receiver asked for while another one held the session: the old session's end leads to it.
    private var switchingTo: TargetDevice? = null

    // Whether the session an "ending" announced was up: the SDK can announce an end it takes on an error.
    private var endingWasUp = false

    // The receiver said it plays nothing, its queue over say. Until it says anything, it counts as playing.
    private var receiverIdle = false

    // The held session was up, or is coming back: an end on an error then loses a receiver.
    private val wasUp: Boolean
        get() = snapshot.phase == TargetPhase.CONNECTED || snapshot.reconnecting ||
            (snapshot.phase == TargetPhase.ENDING && endingWasUp)

    /** A switch is on its way: asking the receiver it leaves is a request again, not a no-op. */
    val isSwitching: Boolean
        get() = switchingTo != null

    /**
     * A connection asked from this phone; the SDK's own events follow. Over another receiver, a switch
     * starts; over the held one while a switch takes its session away, the last request wins. True when
     * the state changed.
     */
    fun connectRequested(device: TargetDevice): Boolean {
        if (snapshot.phase != TargetPhase.NONE) {
            if (snapshot.target?.id != device.id || switchingTo != null) switchingTo = device
            // The failure the last request left goes with this one: the same refusal again is then a change the
            // listeners hear, and an earlier one is never read as this request's answer.
            return update(failed(snapshot.copy(error = null), null, null, null))
        }
        switchingTo = null
        return update(RemoteTargetSnapshot(TargetPhase.CONNECTING, RemoteTarget.of(device), reconnecting = false, error = null))
    }

    /** A disconnection asked from this phone: a switch on its way goes with the session. */
    fun disconnectRequested() {
        switchingTo = null
    }

    /** What the receiver's media status last said: playing, paused or loading something, or nothing. */
    fun mediaChanged(playing: Boolean) {
        receiverIdle = !playing
    }

    /**
     * Drops the cause of the last end once a sheet has shown it, so it is not drawn again later. A session the
     * SDK kept keeps its cause: only a failure with nothing held is cleared.
     */
    fun clearFailure(): Boolean {
        if (snapshot.phase != TargetPhase.NONE || snapshot.error == null) return false
        snapshot = RemoteTargetSnapshot.NONE
        return true
    }

    /** The receiver's volume, as the SDK reports it: held only for a session connecting or connected. */
    fun volumeChanged(level: Double, muted: Boolean, deviceMuted: Boolean = false): Boolean {
        if (snapshot.phase != TargetPhase.CONNECTING && snapshot.phase != TargetPhase.CONNECTED) return false
        val next = snapshot.copy(volume = level.coerceIn(0.0, 1.0), muted = muted, deviceMuted = deviceMuted)
        if (next == snapshot) return false
        snapshot = next
        return true
    }

    /**
     * True when the state changed. An event without its device keeps the target already known. [code] is
     * the SDK's status code for [error], when the SDK gave one.
     */
    fun sessionEvent(event: String, device: TargetDevice?, error: String?, code: Int? = null): Boolean {
        val switching = switchingTo
        val failure = event == "ended" || event == "startFailed"
        // The only start in flight during a switch is the asked receiver's, so a start failure without
        // its device is that one's.
        val askedFailed = device?.id == switching?.id || (device == null && event == "startFailed")
        if (failure && switching != null && askedFailed) {
            val held = snapshot.target?.id == switching.id
            // Asked back while a switch ended its session: that end leads to it again.
            if (held && snapshot.phase != TargetPhase.CONNECTING && event == "ended") {
                return update(RemoteTargetSnapshot(TargetPhase.CONNECTING, RemoteTarget.of(switching), reconnecting = false, error = null))
            }
            // The asked receiver failed. Once the old session ended it was the target; before that, the port
            // refused it at once, or that end never came, and the receiver holding the session stays, with the cause.
            switchingTo = null
            if (!held || snapshot.phase != TargetPhase.CONNECTING) {
                // A session that said it was ending and never ended is still there, whichever receiver was asked.
                val kept = if (snapshot.phase == TargetPhase.ENDING) snapshot.copy(phase = TargetPhase.CONNECTED) else snapshot
                return update(failed(kept.copy(error = error), error, code, RemoteTarget.of(switching)))
            }
            return update(failed(RemoteTargetSnapshot(TargetPhase.NONE, null, reconnecting = false, error = error), error, code, RemoteTarget.of(switching)))
        }
        if (event in END_EVENTS && device != null && heldOtherThan(device)) return false
        if (failure && switching != null) {
            return update(RemoteTargetSnapshot(TargetPhase.CONNECTING, RemoteTarget.of(switching), reconnecting = false, error = null))
        }
        if ((event == "started" || event == "resumed") && device != null && device.id == switching?.id) switchingTo = null
        val target = device?.let(RemoteTarget::of) ?: snapshot.target
        val next = when (event) {
            "starting" -> {
                receiverIdle = false
                RemoteTargetSnapshot(TargetPhase.CONNECTING, target, reconnecting = false, error = null)
            }
            "started", "resumed" -> RemoteTargetSnapshot(TargetPhase.CONNECTED, target, reconnecting = false, error = null)
            // The SDK keeps trying a suspended session on its own: the same target, reconnecting.
            "suspended" -> RemoteTargetSnapshot(TargetPhase.CONNECTING, snapshot.target, reconnecting = true, error = null)
            "resuming" -> RemoteTargetSnapshot(TargetPhase.CONNECTING, target, reconnecting = true, error = null)
            "ending" -> {
                endingWasUp = wasUp
                RemoteTargetSnapshot(TargetPhase.ENDING, snapshot.target, reconnecting = false, error = null)
            }
            "ended", "startFailed" -> {
                // A receiver playing nothing closes its app on its own after a while (Google's idle timeout): an end.
                val cause = error.takeUnless { event == "ended" && wasUp && receiverIdle }
                failed(RemoteTargetSnapshot(TargetPhase.NONE, null, reconnecting = false, error = cause), cause, code, target, wasUp)
            }
            // The SDK kept a session it was asked to end: it stays, with the cause, also when it said it was ending.
            "endRefused" -> {
                if (snapshot.phase == TargetPhase.NONE) return false
                val phase = if (snapshot.phase == TargetPhase.ENDING) TargetPhase.CONNECTED else snapshot.phase
                failed(snapshot.copy(phase = phase, error = error), error, code, snapshot.target)
            }
            else -> return false
        }
        return update(next)
    }

    // An error names the receiver it belongs to and the SDK's code for it; no error names neither.
    private fun failed(next: RemoteTargetSnapshot, error: String?, code: Int?, target: RemoteTarget?, lost: Boolean = false) =
        if (error == null) {
            next.copy(errorCode = null, failedTarget = null, lost = false)
        } else {
            next.copy(errorCode = code, failedTarget = target, lost = lost)
        }

    // The same session keeps the volume the SDK last reported; another target, or none, starts without one.
    private fun update(next: RemoteTargetSnapshot): Boolean {
        val sameSession = next.phase != TargetPhase.NONE && next.target?.id == snapshot.target?.id
        val carried =
            if (sameSession) {
                next.copy(volume = snapshot.volume, muted = snapshot.muted, deviceMuted = snapshot.deviceMuted)
            } else {
                next.copy(volume = null, muted = false, deviceMuted = false)
            }
        if (carried == snapshot) return false
        snapshot = carried
        return true
    }

    // An ending session is still held: a late end of the receiver before it must not end it.
    private fun heldOtherThan(device: TargetDevice): Boolean {
        val held = snapshot.target ?: return false
        return snapshot.phase != TargetPhase.NONE && held.id != device.id
    }

    private companion object {
        val END_EVENTS = setOf("ending", "ended", "startFailed")
    }
}
