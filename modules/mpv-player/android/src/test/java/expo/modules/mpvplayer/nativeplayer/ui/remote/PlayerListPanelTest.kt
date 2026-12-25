package expo.modules.mpvplayer.nativeplayer.ui.remote

import android.content.res.Resources
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import expo.modules.mpvplayer.cast.target.RemoteTargetHub
import expo.modules.mpvplayer.nativeplayer.AudioPlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListPromptRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListActionRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListRowRecord
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.TalkBackCursor
import expo.modules.mpvplayer.nativeplayer.audio.AudioPlayerSession
import java.time.Duration
import kotlin.math.abs
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

/** Material's sheet says its own strings, which a library's unit tests have none of. */
class SheetActivity : ComponentActivity() {
    private val wordless by lazy {
        val own = super.getResources()
        @Suppress("DEPRECATION")
        object : Resources(own.assets, own.displayMetrics, own.configuration) {
            override fun getText(id: Int): CharSequence = try { super.getText(id) } catch (_: NotFoundException) { "" }
        }
    }

    override fun getResources(): Resources = wordless
}

// The list panel as it is drawn, in its sheet, moved by a finger and answered as JS answers. Native graphics: see
// AudioPlayerScreenTest.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h640dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PlayerListPanelTest {
    private val activity = Robolectric.buildActivity(SheetActivity::class.java).setup().get()
    private val asked = mutableListOf<Map<String, Any?>>()
    private val session = AudioPlayerSession(
        emit = { name, body -> if (name == "onAudioPlayerAction") heard(body) },
        onTornDown = {},
        hub = RemoteTargetHub(),
    )

    /** The queue JS holds: how many tracks, the one playing, and the index it last centred its window on. */
    private var tracks = 5_000
    private var playing = 2_000
    private var around: Int? = null
    private var answerMs = 100L

    private fun heard(body: Map<String, Any?>) {
        asked += body
        if (body["type"] != "listOpen") return
        around = (body["around"] as? Number)?.toInt()
        Handler(Looper.getMainLooper()).postDelayed({ publish(queue()) }, answerMs)
    }

    /** What JS sends of it: queueList and listWindow, in audioPlayerList.ts. */
    private fun queue() = AudioPlayerListRecord().apply {
        val listed = tracks - playing
        val count = minOf(WINDOW, listed)
        id = "queue"
        title = "Queue"
        editable = true
        currentId = "t$playing"
        currentLabel = "Now playing"
        nextLabel = "Up next"
        first = playing
        offset = playing + ((around ?: playing) - playing - WINDOW / 2).coerceIn(0, listed - count)
        total = tracks
        rows = (offset until offset + count).map { index ->
            AudioPlayerListRowRecord().also {
                it.id = "t$index"
                it.title = "Track $index"
            }
        }
    }

    private fun publish(shown: AudioPlayerListRecord?) = session.update(config(shown))

    private fun config(shown: AudioPlayerListRecord?) = AudioPlayerConfigRecord().apply {
        metadata = MetadataRecord().also {
            it.itemId = "a"
            it.title = "Blue in Green"
        }
        durationSec = 240.0
        list = shown
    }

    @Before
    fun present() {
        PlayerTestLooper.holdFrames()
        session.present(activity, config(null))
        PlayerTestLooper.run()
    }

    @After
    fun close() {
        session.teardownImmediately()
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun everyView(root: View): List<View> =
        if (root is ViewGroup) listOf(root) + (0 until root.childCount).flatMap { everyView(root.getChildAt(it)) } else listOf(root)

    private val sheet: View get() = ShadowDialog.getLatestDialog().window!!.decorView

    private fun root(): RootForTest = everyView(sheet).filterIsInstance<ViewRootForTest>().first()

    private fun nodes(): List<SemanticsNode> {
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        return walk(root().semanticsOwner.rootSemanticsNode)
    }

    private fun node(text: String) = nodes().first { node ->
        node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == text } ||
            text in node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()
    }

    /** Lets [ms] pass, a frame at a time. Robolectric draws none: each one is placed by hand. */
    private fun pass(ms: Long) = repeat((ms / FRAME_MS).toInt()) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(FRAME_MS))
        if (ShadowDialog.getLatestDialog()?.isShowing == true) {
            root().measureAndLayoutForTest()
            follow()
        }
    }

    /** The first row on screen at the last frame, and each frame it was not a neighbour of the one before. */
    private var top: Int? = null
    private val jumps = mutableListOf<String>()

    private fun follow() {
        val now = shown().firstOrNull()?.first
        top?.let { if (now == null || abs(now - it) > 5) jumps += "$it to $now" }
        top = now
    }

    private fun assertStill() = assertEquals(emptyList<String>(), jumps)

    private fun open(list: AudioPlayerListRecord) {
        publish(list)
        pass(1_000)
    }

    private var downAt = 0L

    private fun touch(action: Int, x: Float, y: Float) {
        if (action == MotionEvent.ACTION_DOWN) downAt = SystemClock.uptimeMillis()
        val event = MotionEvent.obtain(downAt, SystemClock.uptimeMillis(), action, x, y, 0)
        sheet.dispatchTouchEvent(event)
        event.recycle()
    }

    /** A finger that goes from [from] to [to], then waits before it leaves: the list keeps no speed. */
    private fun swipe(from: Float, to: Float, steps: Int = 10, rest: Boolean = true, x: Float = 100f) {
        touch(MotionEvent.ACTION_DOWN, x, from)
        for (step in 1..steps) {
            pass(FRAME_MS)
            touch(MotionEvent.ACTION_MOVE, x, from + (to - from) * step / steps)
        }
        if (rest) repeat(10) {
            pass(FRAME_MS)
            touch(MotionEvent.ACTION_MOVE, x, to)
        }
        touch(MotionEvent.ACTION_UP, x, to)
    }

    /** The rows on screen and where they are, from the top. */
    private fun shown(): List<Pair<Int, Float>> = nodes()
        .filter { it.boundsInRoot.height > 0f }
        .flatMap { node ->
            node.config.getOrNull(SemanticsProperties.Text).orEmpty()
                .filter { it.text.startsWith("Track ") }
                .map { it.text.removePrefix("Track ").toInt() to node.positionInRoot.y }
        }
        .sortedBy { it.second }

    /** The tracks JS was asked for the rows around. */
    private fun opens() = asked.filter { it["type"] == "listOpen" }.map { it["around"] }

    /** Straight to the row at [index] of the window. */
    private fun jumpTo(index: Int) {
        nodes().first { SemanticsActions.ScrollToIndex in it.config }.config[SemanticsActions.ScrollToIndex].action!!(index)
        top = null
        pass(100)
    }

    private fun swipeUntilAsked(up: Boolean, from: Int) {
        jumpTo(from)
        val before = opens().size
        var swipes = 0
        while (opens().size == before && swipes++ < 12) if (up) swipe(from = 300f, to = 560f) else swipe(from = 560f, to = 300f)
        assertEquals(before + 1, opens().size)
    }

    // The list follows the row at its top by its key, but looks for it only some hundred rows around where it was. Past
    // that it stayed at the same index, on other tracks, there near the edge again: it went on by itself to the end.
    @Test
    fun aNewWindowBelowLeavesTheRowsWhereTheyAre() {
        open(queue())
        swipeUntilAsked(up = false, from = 340)
        pass(1_000)

        assertEquals(listOf(2_360), opens())
        assertStill()
    }

    @Test
    fun aNewWindowAboveLeavesTheRowsWhereTheyAre() {
        open(queue())
        swipeUntilAsked(up = false, from = 340)
        pass(500)
        swipeUntilAsked(up = true, from = 60)
        pass(1_000)

        assertEquals(listOf(2_360, 2_199), opens())
        assertStill()
    }

    @Test
    fun theLastWindowStopsOnTheLastTrack() {
        tracks = 2_700
        open(queue())
        swipeUntilAsked(up = false, from = 340)
        pass(500)
        // Rows of the last window: 2 300 to 2 699.
        swipeUntilAsked(up = false, from = 340)
        pass(500)
        jumpTo(380)
        repeat(12) { swipe(from = 560f, to = 300f) }
        pass(500)

        assertEquals(2, opens().size)
        assertEquals(2_699, shown().last().first)
        assertStill()
    }

    @Test
    fun aQueueInOneWindowAsksForNothing() {
        tracks = 2_300
        open(queue())
        jumpTo(280)
        repeat(12) { swipe(from = 560f, to = 300f) }

        assertEquals(emptyList<Int>(), opens())
        assertEquals(2_299, shown().last().first)
        assertStill()
    }

    // JS answers after the finger has reached the window's last row: the next one is then more than a window's half away.
    @Test
    fun aLateAnswerLeavesTheRowsWhereTheyAre() {
        answerMs = 8_000
        open(queue())
        swipeUntilAsked(up = false, from = 340)
        repeat(12) { swipe(from = 560f, to = 300f) }
        assertEquals(2_399, shown().last().first)
        pass(8_000)

        assertEquals(1, opens().size)
        assertStill()
        // The finger goes on from there.
        swipe(from = 560f, to = 300f)
        assertEquals(2_404f, shown().last().first.toFloat(), 1f)
        assertStill()
    }

    @Test
    fun theNextTrackLeavesTheRowsWhereTheyAre() {
        open(queue())
        swipeUntilAsked(up = false, from = 340)
        playing++
        publish(queue())
        pass(1_000)

        assertEquals(1, opens().size)
        assertStill()
    }

    /** Holds the third row by its handle near the bottom of the list, or [fast] past it, for [ms], then lets it go in the middle. */
    private fun carryDown(ms: Long, fast: Boolean = false): Int {
        jumpTo(340)
        val (track, top) = shown()[2]
        touch(MotionEvent.ACTION_DOWN, HANDLE_X, top + 28f)
        for (y in (top + 28f).toInt()..(if (fast) 720 else 635) step 20) {
            pass(FRAME_MS)
            touch(MotionEvent.ACTION_MOVE, HANDLE_X, y.toFloat())
        }
        pass(ms)
        // Away from the edge: the list stops.
        repeat(2) {
            touch(MotionEvent.ACTION_MOVE, HANDLE_X, 400f)
            pass(FRAME_MS)
        }
        touch(MotionEvent.ACTION_UP, HANDLE_X, 400f)
        pass(500)
        return track
    }

    @Test
    fun aHeldRowIsLetGoUnderTheFingerInTheNewWindow() {
        open(queue())
        val track = carryDown(ms = 6_000)

        assertEquals(1, opens().size)
        assertStill()
        assertEquals(track, asked.single { it["type"] == "listMove" }["from"])
        assertEquals(400f, shown().first { it.first == track }.second + 28f, 56f)
    }

    @Test
    fun aHeldRowGoesThroughTwoWindowsInOneGesture() {
        open(queue())
        val track = carryDown(ms = 36_000, fast = true)

        assertEquals(2, opens().size)
        assertStill()
        val move = asked.single { it["type"] == "listMove" }
        assertEquals(track, move["from"])
        assertTrue("$move", move["to"] as Int - track > 214)
        assertEquals(400f, shown().first { it.first == track }.second + 28f, 56f)
    }

    // The list composes the next rows ahead, by their index: at the new window's arrival that index is another track's,
    // which asked for the rows around itself.
    @Test
    fun aFlingIntoANewWindowAsksForItOnce() {
        open(queue())
        jumpTo(300)
        swipe(from = 600f, to = 150f, steps = 4, rest = false)
        pass(3_000)

        assertEquals(listOf(2_360), opens())
        assertStill()
    }

    private fun naming(error: String? = null, busy: String? = null) = AudioPlayerListRecord().apply {
        id = "playlists"
        title = "Add to playlist"
        prompt = AudioPlayerListPromptRecord().also {
            it.title = "Create playlist"
            it.placeholder = "Playlist name"
            it.confirm = "Create"
            it.cancel = "Back"
            it.value = "Mix"
            it.error = error
            it.busy = busy
        }
    }

    /** The keyboard, [height] high. */
    private fun keyboard(height: Int) {
        val insets = WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, height))
            .setVisible(WindowInsetsCompat.Type.ime(), true).build()
        ViewCompat.dispatchApplyWindowInsets((root() as ViewRootForTest).view, insets)
        pass(1_000)
    }

    /** How much of [text] shows, and how much there is. */
    private fun seen(text: String) = node(text).let { it.boundsInRoot.height to it.size.height.toFloat() }

    private fun assertSeen(text: String) = seen(text).let { (seen, whole) -> assertEquals(text, whole, seen, 0.5f) }

    private fun nameOnItsSide(keyboard: Int) {
        open(naming())
        keyboard(keyboard)
        assertSeen("Playlist name")

        publish(naming(error = FAILED))
        pass(1_000)
        assertSeen(FAILED)

        // Its button is under the keyboard: the finger brings it up.
        val (x, y) = node(FAILED).boundsInRoot.center
        swipe(from = y, to = y - 200f, x = x)
        assertSeen("Create")
    }

    @Test
    @Config(sdk = [34], qualifiers = "w640dp-h360dp-land-mdpi")
    fun theNameShowsOnASmallPhoneOnItsSide() = nameOnItsSide(keyboard = 239)

    @Test
    @Config(sdk = [34], qualifiers = "w914dp-h411dp-land-mdpi")
    fun theNameShowsOnALargePhoneOnItsSide() = nameOnItsSide(keyboard = 261)

    @Test
    @Config(sdk = [34], qualifiers = "w360dp-h640dp-mdpi", fontScale = 2f)
    fun theWholeFormShowsUprightAtTwiceTheTextSize() {
        open(naming(error = FAILED))
        keyboard(299)

        listOf("Playlist name", FAILED, "Create").forEach(::assertSeen)
    }

    /** What of [text] is drawn, on its own: a row's texts and glyphs are one node for TalkBack. */
    private fun drawn(text: String): Rect? {
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        return walk(root().semanticsOwner.unmergedRootSemanticsNode).firstOrNull { node ->
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == text } ||
                text in node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()
        }?.boundsInRoot
    }

    // An add can take seconds: with nothing on the row, the press looked lost.
    @Test
    fun aBusyRowSpinsWhereItsCheckComes() {
        fun said(row: String) = node(row).config.getOrNull(SemanticsProperties.ContentDescription)
        open(playlists())
        val titles = listOf("Calm", "Road trip").map(::drawn)
        assertNull(said("Road trip"))

        publish(playlists { it.busy = "Loading..." })
        pass(500)
        val spinner = drawn("Loading...")
        assertEquals(listOf("Loading..."), said("Road trip"))
        assertNull(said("Calm"))
        assertEquals(titles, listOf("Calm", "Road trip").map(::drawn))

        publish(playlists { it.check = "Added to Road trip" })
        pass(500)
        assertEquals(listOf("Added to Road trip"), said("Road trip"))
        assertEquals(drawn("Added to Road trip"), spinner)
        assertEquals(titles, listOf("Calm", "Road trip").map(::drawn))
    }

    @Test
    fun theButtonSaysItWaitsForTheNewPlaylist() {
        fun said() = node("Create").config[SemanticsProperties.ContentDescription]
        open(naming())
        val button = node("Create").boundsInRoot
        assertEquals(listOf("Create"), said())

        publish(naming(busy = "Loading..."))
        pass(500)
        assertEquals(listOf("Create", "Loading..."), said())
        assertEquals(button, node("Create").boundsInRoot)
    }

    /** Two playlists, the second one marked. */
    private fun playlists(mark: (AudioPlayerListRowRecord) -> Unit = {}) = AudioPlayerListRecord().apply {
        id = "playlists"
        title = "Add to playlist"
        rows = listOf("Calm", "Road trip").map { name ->
            AudioPlayerListRowRecord().also {
                it.id = name
                it.title = name
                it.subtitle = "12 tracks"
            }
        }
        rows.last().let(mark)
        total = rows.size
    }

    // TalkBack's voice pauses a book: the time beside "Add a bookmark", read again each second, kept it from moving on.
    @Test
    fun theBookmarksTimeSaysNothingNewWhileItPlaysOn() {
        fun saysAt(second: Double): List<String> {
            session.update(config(bookmarks()).apply {
                playing = true
                positionSec = second
            })
            pass(500)
            return node("Add a bookmark").config[SemanticsProperties.Text].map { it.text }
        }

        saysAt(10.0)
        // Until TalkBack's cursor comes, it is where the playback is.
        val first = saysAt(12.0)
        assertEquals(listOf("Add a bookmark", "0:12"), first)
        TalkBackCursor.moveTo(root() as ViewRootForTest, node("Add a bookmark"))
        for (second in listOf(13.0, 14.0, 15.0)) assertEquals("at $second", first, saysAt(second))
        // A skip is said at once.
        assertEquals(listOf("Add a bookmark", "0:40"), saysAt(40.0))
    }

    private fun bookmarks() = AudioPlayerListRecord().apply {
        id = "bookmarks"
        title = "Bookmarks"
        action = AudioPlayerListActionRecord().also {
            it.id = "add"
            it.title = "Add a bookmark"
            it.showsPosition = true
        }
    }

    private companion object {
        /** AUDIO_PLAYER_LIST_WINDOW. */
        const val WINDOW = 400
        const val HANDLE_X = 328f
        const val FAILED = "Failed to create playlist"
        const val FRAME_MS = 16L
    }
}
