package expo.modules.mpvplayer.nativeplayer

import androidx.activity.ComponentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.events.BasicEventListener
import expo.modules.kotlin.events.EventName
import expo.modules.mpvplayer.nativeplayer.engine.RemoteOnlyEngine
import expo.modules.mpvplayer.nativeplayer.remote.RemoteEngineLease
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// One player at a time, local or remote. presentPlayer runs on Expo's default queue and presentRemotePlayer on
// main: a call that lands between the other's check and its reservation must still find the slot taken.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativePlayerModuleSlotTest {
    private class Answers : Promise {
        var resolved = 0
        val rejections = mutableListOf<String?>()
        override fun resolve(value: Any?) { resolved++ }
        override fun reject(code: String?, message: String?, cause: Throwable?) { rejections += code }
    }

    private val module = NativePlayerModule()
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
    private val local = Answers()
    private val remote = Answers()
    private var leases = 0
    private var released = 0
    private val alreadyPresented = PlayerAlreadyPresentedException().code

    @Before
    fun holdTheFrames() {
        PlayerTestLooper.holdFrames()
    }

    @After
    fun destroyTheModule() {
        (module.definition().eventListeners.getValue(EventName.MODULE_DESTROY) as BasicEventListener).call()
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    // ExoPlayer: mpv's native library does not load on the JVM. Nothing listens on the discard port.
    private fun presentLocal(answers: Answers = local) = module.presentPlayer(
        PlayerPresentConfigRecord().apply {
            engine = "exoplayer"
            stream = StreamConfigRecord().apply { url = "http://127.0.0.1:9/Videos/item/stream.mkv" }
            metadata = MetadataRecord().apply { itemId = "film" }
        },
        answers,
        presenterProvider = { activity },
    ) { _, _ -> }

    private fun presentRemote(presenter: () -> ComponentActivity? = { activity }) = module.presentRemotePlayer(
        RemotePlayerConfigRecord(),
        remote,
        isTv = false,
        leaseProvider = {
            leases++
            RemoteEngineLease(RemoteOnlyEngine()) { released++ }
        },
        presenterProvider = presenter,
    ) { _, _ -> }

    // Both screens opened, and the module tracked only the remote one.
    @Test
    fun aLocalPlayerPresentedWhileTheRemoteOneLooksForItsActivityKeepsTheSlot() {
        presentRemote(presenter = {
            Thread { presentLocal() }.apply { start(); join() }
            activity
        })
        PlayerTestLooper.run()

        assertEquals(listOf(alreadyPresented), remote.rejections)
        assertEquals(0, remote.resolved)
        assertEquals(1, released)
        assertEquals(1, local.resolved)
        val third = Answers()
        presentLocal(third)
        assertEquals(listOf(alreadyPresented), third.rejections)
    }

    @Test
    fun aLocalPlayerUpRefusesARemoteOneWithoutBorrowingAnEngine() {
        presentLocal()
        PlayerTestLooper.run()

        presentRemote()

        assertEquals(listOf(alreadyPresented), remote.rejections)
        assertEquals(0, leases)
    }

    @Test
    fun aRemotePlayerUpRefusesALocalOneUntilItCloses() {
        presentRemote()
        PlayerTestLooper.run()
        assertEquals(1, remote.resolved)

        presentLocal()
        assertEquals(listOf(alreadyPresented), local.rejections)

        activity.onBackPressedDispatcher.onBackPressed()
        PlayerTestLooper.run()
        assertEquals(1, released)

        presentLocal()
        PlayerTestLooper.run()
        assertEquals(1, local.resolved)
    }
}
