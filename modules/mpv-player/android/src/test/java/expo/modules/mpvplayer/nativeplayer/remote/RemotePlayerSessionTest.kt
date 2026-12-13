package expo.modules.mpvplayer.nativeplayer.remote

import android.content.pm.ActivityInfo
import android.os.Looper.getMainLooper
import android.view.KeyEvent
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.ui.platform.ComposeView
import expo.modules.mpvplayer.cast.engine.ManualScheduler
import expo.modules.mpvplayer.cast.output.OutputPickerPresenter
import expo.modules.mpvplayer.cast.target.FakeCastDevices
import expo.modules.mpvplayer.cast.target.RemoteTargetConstants
import expo.modules.mpvplayer.cast.target.RemoteTargetHub
import expo.modules.mpvplayer.cast.target.TargetPhase
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.NativePlayerSession
import expo.modules.mpvplayer.nativeplayer.RemotePlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.RemoteTintRecord
import expo.modules.mpvplayer.nativeplayer.jsTransportTarget
import expo.modules.mpvplayer.nativeplayer.engine.RemoteOnlyEngine
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

// The remote screen is the chrome over a remote engine and nothing else: no surface, no change to the window
// (the bars stay, the phone sleeps, it turns with the phone), and closing it hands the engine back without
// stopping the TV. Every event it sends says it is remote.
@RunWith(RobolectricTestRunner::class)
class RemotePlayerSessionTest {
    private class StopCountingEngine : RemoteOnlyEngine() {
        var stops = 0
        override fun stop() {
            stops += 1
        }
    }

    private val engine = StopCountingEngine()
    private var released = 0
    private var tornDown = 0
    private val events = mutableListOf<Pair<String, Map<String, Any?>>>()
    private val screen = Robolectric.buildActivity(ComponentActivity::class.java).setup()
    private val activity: ComponentActivity get() = screen.get()
    private var session: RemotePlayerSession? = null

    // Every test closes what it opened: a screen left up would outlive its test on the main looper.
    @After
    fun closeLeftovers() {
        session?.teardownImmediately()
        OutputPickerPresenter.dismiss()
        screen.pause().stop().destroy()
        shadowOf(getMainLooper()).idle()
    }

    // `idle = false` leaves the main looper alone: Robolectric cannot compose the output sheet's material sheet.
    private fun presented(
        on: ComponentActivity = activity,
        idle: Boolean = true,
        hub: RemoteTargetHub = RemoteTargetHub(),
    ): RemotePlayerSession {
        val session = RemotePlayerSession(
            hub = hub,
            lease = RemoteEngineLease(engine) { released += 1 },
            emit = { name, body -> events += name to body },
            onTornDown = { tornDown += 1 },
            screenContent = { _, _ -> },
        )
        session.present(on, RemotePlayerConfigRecord().also {
            it.metadata = MetadataRecord().also { metadata -> metadata.title = "Bench episode" }
            it.targetName = "Bench TV"
        })
        if (idle) shadowOf(getMainLooper()).idle()
        this.session = session
        return session
    }

    private fun content(): ViewGroup = activity.findViewById(android.R.id.content)

    private fun everyView(root: View): List<View> =
        if (root is ViewGroup) listOf(root) + (0 until root.childCount).flatMap { everyView(root.getChildAt(it)) } else listOf(root)

    private fun hasScreen(): Boolean = everyView(content()).any { it is ComposeView }

    // The TV button says the session's state (connected, connecting) to TalkBack, as the local chrome's does.
    @Test
    fun theTvButtonFollowsTheCastSession() {
        val scheduler = ManualScheduler()
        val hub = RemoteTargetHub().also { it.install(FakeCastDevices(scheduler.schedule)) }
        hub.startDiscovery(RemoteTargetHub.APP_DISCOVERY)
        hub.connect(FakeCastDevices.DEVICES[0].id)
        scheduler.advance(RemoteTargetConstants.FAKE_CONNECT_DELAY_MS)

        val session = presented(hub = hub)
        assertEquals(TargetPhase.CONNECTED, session.viewModel.castPhase)

        hub.disconnect(stopPlayback = false)
        scheduler.advance(RemoteTargetConstants.FAKE_CONNECT_DELAY_MS)
        assertEquals(TargetPhase.NONE, session.viewModel.castPhase)
    }

    @Test
    fun aRemoteSessionShowsNoSurface() {
        presented()

        assertTrue(hasScreen())
        assertFalse(everyView(activity.window.decorView).any { it is SurfaceView })
    }

    @Test
    fun aRemoteSessionLeavesTheWindowAlone() {
        val orientation = activity.requestedOrientation
        @Suppress("DEPRECATION")
        val uiVisibility = activity.window.decorView.systemUiVisibility

        presented()

        assertEquals(0, activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        assertEquals(orientation, activity.requestedOrientation)
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, activity.requestedOrientation)
        @Suppress("DEPRECATION")
        assertEquals(uiVisibility, activity.window.decorView.systemUiVisibility)
        assertEquals(0, activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_FULLSCREEN)
    }

    @Test
    fun closingARemoteSessionReleasesItsLeaseAndNeverStopsTheEngine() {
        val session = presented()

        session.dismiss("closeButton")
        shadowOf(getMainLooper()).idle()

        assertEquals(1, released)
        assertEquals(0, engine.stops)
        assertNull(engine.delegate)
        assertFalse(hasScreen())
        assertEquals(1, tornDown)
        assertEquals("closeButton", events.single { it.first == "onDismiss" }.second["reason"])
    }

    /** React Native's activity as the app has it, predictive back off: a back key reaches JS first. */
    class JsFirstActivity : ComponentActivity() {
        var jsBacks = 0

        @Deprecated("The path a back key takes in the app")
        override fun onBackPressed() {
            jsBacks += 1
        }
    }

    // The app turns predictive back off, so a back key goes to React Native's onBackPressed, and JS, before any
    // dispatcher callback, and JS pops its own page under the remote screen when it has one. The screen takes it first.
    @Test
    fun theBackKeyClosesTheRemoteSessionBeforeJsSeesIt() {
        val js = Robolectric.buildActivity(JsFirstActivity::class.java).setup()
        val roots = js.get().findViewById<ViewGroup>(android.R.id.content).childCount
        presented(js.get())

        js.get().dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK))
        js.get().dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK))
        shadowOf(getMainLooper()).idle()

        assertEquals(0, js.get().jsBacks)
        assertEquals(1, released)
        assertEquals("closeButton", events.single { it.first == "onDismiss" }.second["reason"])
        assertEquals(roots, js.get().findViewById<ViewGroup>(android.R.id.content).childCount)
        js.pause().stop().destroy()
    }

    @Test
    fun backClosesTheRemoteSession() {
        presented()

        activity.onBackPressedDispatcher.onBackPressed()
        shadowOf(getMainLooper()).idle()

        assertEquals(1, released)
        assertFalse(hasScreen())
        assertEquals("closeButton", events.single { it.first == "onDismiss" }.second["reason"])
    }

    // JS's dismiss runs on Expo's default queue, Back on main: whoever closes first owns the release, the
    // others only complete.
    @Test
    fun aRemoteSessionClosedFromSeveralSidesClosesOnce() {
        val session = presented()
        var completions = 0

        Thread { session.dismiss("programmatic") { completions++ } }.apply { start(); join() }
        activity.onBackPressedDispatcher.onBackPressed()
        assertFalse(session.teardownImmediately())
        shadowOf(getMainLooper()).idle()

        assertEquals(1, completions)
        assertEquals(1, released)
        assertEquals(1, tornDown)
        assertEquals("programmatic", events.single { it.first == "onDismiss" }.second["reason"])
    }

    @Test
    fun aReloadOfTheAppDetachesWithoutStopping() {
        val session = presented()

        session.teardownImmediately()
        shadowOf(getMainLooper()).idle()

        assertEquals(1, released)
        assertEquals(0, engine.stops)
        assertNull(engine.delegate)
        assertFalse(hasScreen())
        assertEquals(1, tornDown)
    }

    // The system recreates the activity on a font or display size change: the screen added over the old one
    // would be shown nowhere, so it closes with it (learned fact native-view-dies-with-a-recreated-activity).
    @Test
    fun aRecreatedActivityClosesTheRemoteSession() {
        presented()

        screen.recreate()
        shadowOf(getMainLooper()).idle()

        assertEquals(1, released)
        assertEquals(0, engine.stops)
        assertEquals(1, tornDown)
    }

    @Test
    fun everyEventOfARemoteSessionIsMarked() {
        val session = presented()
        engine.delegate?.onPauseChanged(false)
        engine.delegate?.onPositionChanged(3.0, 120.0, 0.0)

        session.dismiss("closeButton")
        shadowOf(getMainLooper()).idle()

        assertTrue(events.map { it.first }.containsAll(listOf("onPlaybackStateChange", "onProgress", "onDismiss")))
        assertTrue("unmarked: $events", events.all { it.second["remote"] == true })
    }

    @Test
    fun jsTransportOnlyReachesALocalPlayer() {
        val remote = presented()
        val local = NativePlayerSession(emit = { _, _ -> }, onTornDown = {}, presenterProvider = { null })

        assertNull(jsTransportTarget(remote))
        assertSame(local.viewModel, jsTransportTarget(local))
        assertNull(jsTransportTarget(null))
    }

    // The remote screen opens from the app's Cast sheet: the sheet goes first, as for the local player, or it
    // would stay under the screen with its discovery running.
    @Test
    fun aRemoteSessionOpeningOverTheAppsSheetClosesIt() {
        OutputPickerPresenter.present(activity, anchor = null, playingHere = null) {}
        assertTrue(OutputPickerPresenter.isPresented)

        presented(idle = false)

        assertFalse(OutputPickerPresenter.isPresented)
    }

    @Test
    fun aTintFromJsReachesTheScreen() {
        val session = presented()
        assertEquals(RemoteColors.of(null, null, null), session.screenModel?.colors)

        session.updateTint(RemoteTintRecord().also { it.top = "#1F3340"; it.bottom = "#0E1A21"; it.accent = "#C9A7FB" })
        shadowOf(getMainLooper()).idle()

        assertEquals(RemoteColors(top = 0xFF1F3340, bottom = 0xFF0E1A21, accent = 0xFFC9A7FB), session.screenModel?.colors)
    }
}
