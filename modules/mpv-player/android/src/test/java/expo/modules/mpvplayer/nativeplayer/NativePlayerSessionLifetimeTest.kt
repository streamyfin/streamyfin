package expo.modules.mpvplayer.nativeplayer

import android.app.PictureInPictureParams
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.events.BasicEventListener
import expo.modules.kotlin.events.EventName
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** What a native player leaves behind once it ends. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativePlayerSessionLifetimeTest {
    private val events = mutableListOf<String>()
    private var tornDown = 0
    private var resolved = 0
    private val rejections = mutableListOf<String?>()

    private val promise = object : Promise {
        override fun resolve(value: Any?) { resolved++ }
        override fun reject(code: String?, message: String?, cause: Throwable?) {
            rejections += code
        }
    }

    private val sessions = mutableListOf<NativePlayerSession>()

    private fun session(activity: ComponentActivity?) = session { activity }

    private fun session(presenter: () -> ComponentActivity?) = NativePlayerSession(
        emit = { name, _ -> events += name },
        onTornDown = { tornDown++ },
        presenterProvider = presenter,
    ).also { sessions += it }

    @Before
    fun holdTheFrames() {
        PlayerTestLooper.holdFrames()
    }

    // The renderer token is process-wide and released from the main looper: a test that left it
    // held would keep the next test's engine from ever starting.
    @After
    fun releaseTheRenderer() {
        sessions.forEach { it.teardownImmediately() }
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    // ExoPlayer: mpv's native library does not load on the JVM.
    private fun config(allowPip: Boolean = true) = PlayerPresentConfigRecord().apply {
        engine = "exoplayer"
        // Nothing listens on the discard port: the load never gets media, which these tests do not need.
        stream = StreamConfigRecord().apply { url = "http://127.0.0.1:9/Videos/item/stream.mkv" }
        metadata = MetadataRecord().apply { itemId = "film" }
        ui.allowPip = allowPip
    }

    private fun presented(allowPip: Boolean = true): Pair<NativePlayerSession, org.robolectric.android.controller.ActivityController<ComponentActivity>> {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val activity = controller.get()
        shadowOf(activity.packageManager).setSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE, true)
        val session = session(activity)
        session.present(config(allowPip), promise)
        PlayerTestLooper.run()
        return session to controller
    }

    // The module refuses a new player while it holds a session (PlayerAlreadyPresentedException).
    // A session that outlived its player was never dropped, so every play after it was refused
    // until the process died: 112 events from 14 Android users on 0.55.1 and 0.55.2.

    // A play from another client lands while the app has no activity in front.
    @Test
    fun aPlayerWithNoActivityToOpenInLeavesNoSession() {
        session(activity = null).present(config(), promise)

        assertEquals(listOf("NO_PRESENTER"), rejections)
        assertEquals(1, tornDown)
    }

    @Test
    fun aDismissDuringAnUnsuccessfulHostLookupEndsTheSessionOnce() {
        lateinit var player: NativePlayerSession
        var dismissCompletions = 0
        player = session {
            Thread { player.dismiss("programmatic") { dismissCompletions++ } }.apply { start(); join() }
            null
        }

        player.present(config(), promise)
        PlayerTestLooper.run()

        assertEquals(1, tornDown)
        assertFalse("onDismiss" in events)
        assertEquals(listOf("PRESENT_STOPPED"), rejections)
        assertEquals(0, resolved)
        assertEquals(1, dismissCompletions)
    }

    // The system destroys the activity the player sits in; the process, the JS session and the
    // module live on.
    @Test
    fun aPlayerWhoseActivityIsDestroyedEndsItsSession() {
        val (_, controller) = presented()
        assertEquals(emptyList<String?>(), rejections)
        assertEquals(0, tornDown)

        controller.pause().stop().destroy()
        PlayerTestLooper.run()

        assertEquals(1, tornDown)
        // JS ends its own session on onDismiss, and reports the stop to the server.
        assertEquals(1, events.count { it == "onDismiss" })
    }

    @Test
    fun aHostDestroyedBeforeLifecycleRegistrationReleasesTheModuleSlot() {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val activity = controller.get()
        val module = NativePlayerModule()
        try {
            module.presentPlayer(config(), promise, presenterProvider = {
                // The presenter can hand back a reference captured just before Android destroyed it.
                controller.pause().stop().destroy()
                activity
            }) { name, _ -> events += name }
            PlayerTestLooper.run()

            assertEquals(listOf("PRESENT_HOST_LOST"), rejections)
            assertEquals(0, resolved)
            assertFalse("onDismiss" in events)

            val nextActivity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
            module.presentPlayer(config(), promise, presenterProvider = { nextActivity }) { name, _ -> events += name }
            PlayerTestLooper.run()

            assertEquals(1, resolved)
            assertEquals(listOf("PRESENT_HOST_LOST"), rejections)
        } finally {
            (module.definition().eventListeners.getValue(EventName.MODULE_DESTROY) as BasicEventListener).call()
        }
    }

    @Test
    fun aDestroyedHostCancelsQueuedSetupEvenAfterReactNativeClearsIt() {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        var currentActivity: ComponentActivity? = controller.get()
        val module = NativePlayerModule()
        try {
            Thread {
                module.presentPlayer(config(), promise, presenterProvider = { currentActivity }) { name, _ -> events += name }
            }.apply { start(); join() }

            controller.pause().stop().destroy()
            // React Native clears currentActivity when its host is destroyed.
            currentActivity = null
            PlayerTestLooper.run()

            assertEquals(listOf("PRESENT_HOST_LOST"), rejections)
            assertEquals(0, resolved)
            assertFalse("onDismiss" in events)

            currentActivity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
            module.presentPlayer(config(), promise, presenterProvider = { currentActivity }) { name, _ -> events += name }
            PlayerTestLooper.run()

            assertEquals(1, resolved)
            assertEquals(listOf("PRESENT_HOST_LOST"), rejections)
        } finally {
            (module.definition().eventListeners.getValue(EventName.MODULE_DESTROY) as BasicEventListener).call()
        }
    }

    // presentPlayer runs off the main thread, and present posts the player's setup to it. An
    // activity destroyed in between ends the session first (onActivityDestroyed): the setup then
    // built an engine nothing would ever release, and left the play request unanswered.
    @Test
    fun aPlayerEndedBeforeItsSetupRanIsNotBuilt() {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val session = session(controller.get())
        Thread { session.present(config(), promise) }.apply { start(); join() }

        session.dismiss("closeButton")
        PlayerTestLooper.run()

        assertNull(session.engine)
        assertEquals(listOf("PRESENT_CANCELLED"), rejections)
        assertEquals(1, tornDown)
    }

    @Test
    fun aLoadIssuedBeforeSetupRunsBehindItOnMain() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val session = session(activity)
        val replacement = config().apply {
            metadata = MetadataRecord().apply { itemId = "replacement" }
        }
        var itemAfterSetup: String? = null

        Thread {
            session.present(config(), promise)
            // Observe what setup applied before the queued load can replace it.
            Handler(Looper.getMainLooper()).post { itemAfterSetup = session.viewModel.metadata?.itemId }
            session.load(replacement)
        }.apply { start(); join() }
        PlayerTestLooper.run()

        assertEquals(1, resolved)
        assertEquals("film", itemAfterSetup)
        assertEquals("replacement", session.viewModel.metadata?.itemId)
    }

    // The film ends, the sleep timer runs out or the group stops while the player is in its
    // picture in picture window: the app stayed in that window with nothing playing in it.
    @Test
    fun aPlayerClosedInPictureInPictureTakesTheAppOutOfTheWindow() {
        val (session, controller) = presented()
        controller.get().enterPictureInPictureMode()
        assertTrue(controller.get().isInPictureInPictureMode)

        session.dismiss("playbackEnded")

        assertTrue(shadowOf(controller.get()).isTaskMovedToBack)
    }

    @Test
    fun aPlayerTornDownInPictureInPictureTakesTheAppOutOfTheWindow() {
        val (session, controller) = presented()
        controller.get().enterPictureInPictureMode()
        assertTrue(controller.get().isInPictureInPictureMode)

        session.teardownImmediately()

        assertTrue(shadowOf(controller.get()).isTaskMovedToBack)
    }

    @Test
    fun playbackEndingDuringAutomaticPictureInPictureEntryClosesTheLateWindow() {
        val (session, controller) = presented()
        val activity = controller.get()

        session.dismiss("playbackEnded")
        assertFalse(shadowOf(activity).isTaskMovedToBack)

        dispatchPictureInPictureEntry(activity)

        assertTrue(shadowOf(activity).isTaskMovedToBack)
        assertFalse("onPictureInPictureChange" in events)
    }

    @Test
    fun latePictureInPictureEntryKeepsTheNewPlayersWindow() {
        val (previous, controller) = presented()
        val activity = controller.get()
        previous.dismiss("playbackEnded")
        session(activity).present(config(), promise)
        PlayerTestLooper.run()

        dispatchPictureInPictureEntry(activity)

        assertFalse(shadowOf(activity).isTaskMovedToBack)
        assertEquals(1, events.count { it == "onPictureInPictureChange" })
    }

    @Test
    fun latePictureInPictureEntryClosesTheWindowForAPlayerThatDisabledPictureInPicture() {
        val (previous, controller) = presented()
        val activity = controller.get()
        previous.dismiss("playbackEnded")
        session(activity).present(config(allowPip = false), promise)
        PlayerTestLooper.run()

        dispatchPictureInPictureEntry(activity)

        assertTrue(shadowOf(activity).isTaskMovedToBack)
    }

    @Test
    fun aDismissedPlayerDoesNotHearTheNextPictureInPictureEntry() {
        val (session, controller) = presented(allowPip = false)
        session.dismiss("closeButton")

        dispatchPictureInPictureEntry(controller.get())

        assertFalse("onPictureInPictureChange" in events)
    }

    @Test
    fun anImmediatelyTornDownPlayerDoesNotHearTheNextPictureInPictureEntry() {
        val (session, controller) = presented(allowPip = false)
        session.teardownImmediately()

        dispatchPictureInPictureEntry(controller.get())

        assertFalse("onPictureInPictureChange" in events)
    }

    private fun dispatchPictureInPictureEntry(activity: ComponentActivity) {
        activity.enterPictureInPictureMode(PictureInPictureParams.Builder().build())
        activity.onPictureInPictureModeChanged(true, activity.resources.configuration)
    }

    @Test
    fun aPlayerClosedFullScreenLeavesTheAppInFront() {
        val (session, controller) = presented()

        session.dismiss("closeButton")

        assertFalse(shadowOf(controller.get()).isTaskMovedToBack)
    }
}
