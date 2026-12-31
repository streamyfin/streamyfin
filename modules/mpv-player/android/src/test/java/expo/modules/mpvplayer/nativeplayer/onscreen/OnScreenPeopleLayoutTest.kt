package expo.modules.mpvplayer.nativeplayer.onscreen

import android.graphics.Bitmap
import android.graphics.Color
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.OnScreenPersonRecord
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.ui.PlayerScreen
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The cards between the title and the transport, laid out by the real screen: five people with long names. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OnScreenPeopleLayoutTest {
    // As the player has it: the whole screen, without a title bar.
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java)
        .also { it.get().setTheme(android.R.style.Theme_Material_NoActionBar) }.setup().get()
    private val density get() = activity.resources.displayMetrics.density
    private val cast = List(5) {
        OnScreenPersonRecord().apply { id = "$it"; name = "Person $it ".padEnd(LONG, 'n'); imageUrl = "$it" }
    }

    private companion object {
        /** A letter is a pixel wide in these tests: wider than any card. */
        const val LONG = 800
    }

    private class SameThread : AbstractExecutorService() {
        override fun execute(command: Runnable) = command.run()
        override fun shutdown() = Unit
        override fun shutdownNow(): List<Runnable> = emptyList()
        override fun isShutdown() = false
        override fun isTerminated() = false
        override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
    }

    private fun picture(color: Int) = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }

    private fun face(person: Int) = FaceEmbedding(FloatArray(cast.size) { if (it == person) 1f else 0f })

    /** A portrait is a shade of blue, one for each person, and the film's picture, white, holds them all. */
    private val model = OnScreenPeopleModel(
        openReader = {
            object : FaceReader {
                override fun faces(picture: Bitmap, minHeight: Float): List<FaceEmbedding> {
                    val color = picture.getPixel(0, 0)
                    return if (color == Color.WHITE) cast.indices.map(::face) else listOf(face(Color.blue(color)))
                }

                override fun close() = Unit
            }
        },
        loadPortrait = { url, _ -> picture(Color.rgb(0, 0, url.toInt())) },
        choice = object : OnScreenPeopleChoice {
            override var isEnabled = true
        },
        worker = SameThread(),
        clockMs = { 0L },
    )

    @Before
    fun holdTheFrames() {
        OnScreenPeopleModel.wasUnfit = false
        PlayerTestLooper.holdFrames()
    }

    @After
    fun releaseTheFrames() {
        model.stop()
        activity.setContentView(View(activity))
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun nodes(): List<SemanticsNode> {
        fun views(view: View): List<View> =
            listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        return walk(views(activity.window.decorView).filterIsInstance<ViewRootForTest>().first().semanticsOwner.rootSemanticsNode)
    }

    private fun show() {
        val viewModel = PlayerViewModel().apply {
            metadata = MetadataRecord().apply { title = "A Film"; subtitle = "2026" }
            isReadyToSeek = true
            isBuffering = false
        }
        model.picture = { picture(Color.WHITE) }
        viewModel.nameOnScreenPeople(model)
        model.setPeople(cast, "film", null)
        // The session's theme: its line height makes the title bar as high as it is.
        activity.setContentView(ComposeView(activity).apply { setContent { MaterialTheme(darkColorScheme()) { PlayerScreen(viewModel) } } })
        PlayerTestLooper.run()
        assertEquals(cast.map { it.id }, model.listed.map { it.id })
    }

    private fun bounds(node: SemanticsNode) = node.boundsInRoot.let {
        Rect(it.left / density, it.top / density, it.right / density, it.bottom / density)
    }

    private val cards get() = nodes().filter { node ->
        node.layoutInfo.isPlaced && node.config.getOrNull(SemanticsProperties.Text)?.any { it.text.startsWith("Person ") } == true
    }.map(::bounds)

    private fun button(label: String) =
        bounds(nodes().single { it.config.getOrNull(SemanticsProperties.ContentDescription)?.firstOrNull() == label })

    /** Every card shown is whole and clear of the transport. */
    private fun assertCards(shown: Int, rows: Int) {
        show()
        val cards = cards
        assertEquals(shown, cards.size)
        assertEquals(rows, cards.map { it.top }.distinct().size)
        val bottom = cards.maxOf { it.bottom } + 4
        val transport = button("Play").top
        assertTrue("the cards end at $bottom, the transport starts at $transport", bottom <= transport)
    }

    @Test
    @Config(qualifiers = "w640dp-h360dp-land-xhdpi")
    fun aSmallPhoneOnItsSideLeavesTheThirdRowOut() = assertCards(shown = 4, rows = 2)

    @Test
    @Config(qualifiers = "w800dp-h360dp-land-xxhdpi")
    fun aPhoneOnItsSideHoldsFive() = assertCards(shown = 5, rows = 2)

    @Test
    @Config(qualifiers = "w360dp-h740dp-port-xxhdpi")
    fun aPhoneUprightHoldsFive() = assertCards(shown = 5, rows = 3)
}
