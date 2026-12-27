package expo.modules.mpvplayer.cast.target

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.MainThread
import com.google.android.gms.cast.framework.CastContext
import expo.modules.mpvplayer.BuildConfig
import expo.modules.mpvplayer.cast.engine.CastEngine
import expo.modules.mpvplayer.cast.engine.create
import expo.modules.mpvplayer.cast.engine.mainLooperSchedule
import expo.modules.mpvplayer.cast.playback.PlayOnEngine
import expo.modules.mpvplayer.cast.playback.RemotePlayback
import expo.modules.mpvplayer.cast.receiver.ReceiverServer
import expo.modules.mpvplayer.nativeplayer.engine.RemoteEngine
import expo.modules.mpvplayer.nativeplayer.remote.FakeRemoteEngine

/**
 * Gives the shared hub its port, once: every module instance and the debug probe come through here. The Play On half
 * comes first, with no Cast at all; the Cast half joins it once per Cast context.
 */
object RemoteTargets {
    /** Set by `-PstreamyfinFakeCastDevices=true` for tier 1 builds (e2e/README.md); store profiles refuse it. */
    val fakeDevices: Boolean = BuildConfig.FAKE_CAST_DEVICES

    const val FAKE_RECEIVERS_WARNING = "Fake Cast receivers in place of the Cast SDK's: this is a tier 1 build"
    private const val TAG = "StreamyfinCast"

    private var installedFor: CastContext? = null
    private var installed: Pair<RemoteTargetHub, CombinedTargetPort>? = null
    private var castEngineWired = false

    @MainThread
    fun installDefault(context: Context, cast: CastContext, hub: RemoteTargetHub = RemoteTargetHub.shared) {
        if (installedFor === cast) return
        installedFor = cast
        val port = portFor(fakeDevices, { GoogleCastTargetPort.of(context, cast) }, mainLooperSchedule()) { Log.w(TAG, it) }
        installPlayOn(context, hub).attachCast(port)
        wireCastEngine(context)
    }

    /** The hub's port and the remote engine's holder, with what needs no Cast: once per process. */
    @MainThread
    fun installPlayOn(context: Context, hub: RemoteTargetHub = RemoteTargetHub.shared): CombinedTargetPort {
        installed?.takeIf { it.first === hub }?.let { return it.second }
        hub.log = { Log.w(TAG, it) }
        val schedule = mainLooperSchedule()
        hub.schedule = schedule
        val port = CombinedTargetPort(PlayOnTargetPort.shared, schedule)
        installed = hub to port
        hub.install(port)
        wirePlayback(hub)
        return port
    }

    /**
     * The SDK engine's factory over the application's context: the holder keeps it for the life of the process, and
     * the React context it is wired from is replaced by a reload of the JS.
     */
    internal fun castEngineFactory(
        context: Context,
        create: (Context, ReceiverServer) -> RemoteEngine? = { app, server -> CastEngine.create(app, server) },
    ): (ReceiverServer) -> RemoteEngine? {
        val app = context.applicationContext
        return { server -> create(app, server) }
    }

    // The holder of the remote engine follows the hub's session: a Play On device's engine here, a receiver's once
    // Cast is there. It makes none for a receiver until JS gives it a server.
    @MainThread
    private fun wirePlayback(hub: RemoteTargetHub) {
        val playback = RemotePlayback.shared
        playback.usePlayOnFactory { deviceId ->
            PlayOnEngine(deviceId, { SystemClock.elapsedRealtime().toDouble() }, mainLooperSchedule()) {
                PlayOnTargetPort.shared.send(deviceId, it)
            }
        }
        val follow = { snapshot: RemoteTargetSnapshot ->
            val (connected, suspended) = RemotePlayback.sessionOf(snapshot)
            val playOnId = snapshot.target?.takeIf { it.kind == TargetDevice.KIND_PLAYON }?.id
            playback.targetChanged(connected, suspended, playOnId)
        }
        hub.addListener(object : RemoteTargetListener {
            override fun targetChanged(snapshot: RemoteTargetSnapshot) = follow(snapshot)
            override fun devicesChanged(devices: List<TargetDevice>) = Unit
        })
        follow(hub.snapshot)
    }

    // The SDK's engine, or the fake one for the fake receivers, once per process.
    @MainThread
    private fun wireCastEngine(context: Context) {
        if (castEngineWired) return
        castEngineWired = true
        val main = Handler(Looper.getMainLooper())
        RemotePlayback.shared.useFactory(
            RemotePlayback.factoryFor(
                fake = fakeDevices,
                real = castEngineFactory(context),
                fakeEngine = {
                    FakeRemoteEngine(mainLooperSchedule(), { block -> if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block) })
                },
            ),
        )
    }

    /** The fake receivers in a build that asked for them, said out loud, and the Cast SDK everywhere else. */
    internal fun portFor(
        fake: Boolean,
        real: () -> TargetPort,
        schedule: (Long, () -> Unit) -> (() -> Unit),
        warn: (String) -> Unit,
    ): TargetPort {
        if (!fake) return real()
        warn(FAKE_RECEIVERS_WARNING)
        return FakeCastDevices(schedule)
    }
}
