package expo.modules.mpvplayer.nativeplayer

import androidx.activity.ComponentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.events.BasicEventListener
import expo.modules.kotlin.events.EventName
import expo.modules.mpvplayer.cast.engine.ManualScheduler
import expo.modules.mpvplayer.cast.playback.RemotePlayback
import expo.modules.mpvplayer.cast.receiver.ReceiverServer
import expo.modules.mpvplayer.cast.target.RemoteTargetHub
import expo.modules.mpvplayer.nativeplayer.audio.AudioPlayerSession
import expo.modules.mpvplayer.nativeplayer.remote.FakeRemoteEngine
import expo.modules.mpvplayer.nativeplayer.remote.FakeRemoteItem
import expo.modules.mpvplayer.nativeplayer.remote.RemotePlayerSession
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// One player at a time, local, remote or audio. presentPlayer runs on Expo's default queue and presentRemotePlayer on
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
    private val audio = Answers()
    private val clock = ManualScheduler()
    private val engine = FakeRemoteEngine(clock.schedule, { it() }, listOf(FakeRemoteItem("film", 60.0)))

    // A Cast session with its engine loaded and paused: a playing TV keeps the frame callback posting.
    private val playback = RemotePlayback(engineFactory = { engine }).also {
        it.setServer(ReceiverServer("https://jellyfin.example.test", "tok-123", "user-1", "Bench TV"))
        it.targetChanged(connected = true, suspended = false)
        clock.advance(PlayerConstants.FAKE_REMOTE_LOAD_MS)
        engine.pause()
    }
    private var sessions = 0
    private var closedScreens = 0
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
        playback = playback,
        presenterProvider = presenter,
    ) { onTornDown ->
        sessions++
        RemotePlayerSession(
            playback = playback,
            emit = { _, _ -> },
            onTornDown = {
                closedScreens++
                onTornDown()
            },
            screenContent = { _, _ -> },
            hub = RemoteTargetHub(),
        )
    }

    private fun presentAudio(isTv: Boolean = false) =
        module.presentAudioPlayer(AudioPlayerConfigRecord(), audio, isTv, presenterProvider = { activity }) { onTornDown ->
            sessions++
            AudioPlayerSession(emit = { _, _ -> }, onTornDown = onTornDown, screenContent = { _, _ -> }, hub = RemoteTargetHub())
        }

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
        assertEquals(0, closedScreens)
        assertEquals(1, local.resolved)
        val third = Answers()
        presentLocal(third)
        assertEquals(listOf(alreadyPresented), third.rejections)
    }

    @Test
    fun aLocalPlayerUpRefusesARemoteOneWithoutBuildingItsScreen() {
        presentLocal()
        PlayerTestLooper.run()

        presentRemote()

        assertEquals(listOf(alreadyPresented), remote.rejections)
        assertEquals(0, sessions)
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
        assertEquals(1, closedScreens)

        presentLocal()
        PlayerTestLooper.run()
        assertEquals(1, local.resolved)
    }

    @Test
    fun anAudioPlayerUpRefusesTheTwoOthersUntilItCloses() {
        presentAudio()
        PlayerTestLooper.run()
        assertEquals(1, audio.resolved)

        presentLocal()
        presentRemote()
        assertEquals(listOf(alreadyPresented), local.rejections)
        assertEquals(listOf(alreadyPresented), remote.rejections)

        activity.onBackPressedDispatcher.onBackPressed()
        PlayerTestLooper.run()
        presentRemote()
        assertEquals(1, remote.resolved)
    }

    @Test
    fun aMovieOrARemoteUpRefusesAnAudioOneWithoutBuildingItsScreen() {
        presentLocal()
        PlayerTestLooper.run()
        presentAudio()
        assertEquals(listOf(alreadyPresented), audio.rejections)
        assertEquals(0, sessions)
    }

    @Test
    fun aRemoteUpRefusesAnAudioOne() {
        presentRemote()
        PlayerTestLooper.run()
        presentAudio()
        assertEquals(listOf(alreadyPresented), audio.rejections)
    }

    @Test
    fun aTvRefusesAnAudioPlayer() {
        presentAudio(isTv = true)
        assertEquals(listOf(AudioPlayerUnsupportedException().code), audio.rejections)
        assertEquals(0, sessions)
    }
}
