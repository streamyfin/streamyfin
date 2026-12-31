package expo.modules.mpvplayer

import dev.jdtech.mpv.MPVLib as LibMPV
import java.util.concurrent.ConcurrentHashMap
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow

/** libmpv reduced to its properties: a read gives back the last write. */
@Implements(LibMPV::class)
class PropertyLibMpv {
    val properties = ConcurrentHashMap<String, Any>()

    @Implementation
    fun setPropertyDouble(name: String, value: Double) = properties.set(name, value)

    @Implementation
    fun setPropertyInt(name: String, value: Int) = properties.set(name, value)

    @Implementation
    fun setPropertyString(name: String, value: String) = properties.set(name, value)

    @Implementation
    fun getPropertyInt(name: String): Int? = properties[name] as? Int

    @Implementation
    fun getPropertyString(name: String): String? = properties[name] as? String

    @Implementation
    fun command(cmd: Array<String>) {
        // The added file becomes the last track, and the one shown.
        if (cmd[0] == "sub-add") properties["sid"] = addSubtitle(cmd[1].substringAfterLast('.'))
    }

    fun addSubtitle(codec: String): Int {
        val index = properties["track-list/count"] as? Int ?: 0
        properties["track-list/$index/type"] = "sub"
        properties["track-list/$index/id"] = index + 1
        properties["track-list/$index/codec"] = codec
        properties["track-list/count"] = index + 1
        return index + 1
    }

    companion object {
        // Stands in for the class initializer, which loads the native library.
        @Implementation
        @JvmStatic
        fun __staticInitializer__() = Unit
    }
}

/** mpv enlarges an image subtitle with sub-scale too, past the picture (#2679). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [PropertyLibMpv::class], instrumentedPackages = ["dev.jdtech.mpv"])
class ImageSubtitleSizeTest {
    private val renderer = MPVLayerRenderer(RuntimeEnvironment.getApplication())
    private val controls = MpvControlQueue()
    private lateinit var mpv: PropertyLibMpv

    @Before fun startMpv() {
        val lib = Shadow.newInstanceOf(LibMPV::class.java)
        mpv = Shadow.extract(lib)
        val wrapper = MPVLib::class.java.getDeclaredConstructor(LibMPV::class.java)
            .apply { isAccessible = true }
            .newInstance(lib)
        set("controls", controls)
        set("mpv", wrapper)
    }

    private fun set(field: String, value: Any) =
        MPVLayerRenderer::class.java.getDeclaredField(field)
            .apply { isAccessible = true }
            .set(renderer, value)

    private fun assertScale(scale: Double) {
        assertTrue("mpv is still busy", controls.postAndWait(5_000) {})
        assertEquals(scale, mpv.properties["sub-scale"] as Double, 0.0)
    }

    @Test fun anImageKeepsTheSizeItWasMadeWith() {
        renderer.setSubtitleScale(2.9)
        for (codec in listOf("hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "dvb_teletext", "xsub")) {
            renderer.setSubtitleTrack(mpv.addSubtitle(codec))
            assertScale(1.0)
        }
    }

    @Test fun aTextTrackGetsItsSizeBackAfterAnImage() {
        val text = mpv.addSubtitle("subrip")
        val image = mpv.addSubtitle("hdmv_pgs_subtitle")
        renderer.setSubtitleScale(2.9)
        repeat(2) {
            renderer.setSubtitleTrack(text)
            assertScale(2.9)
            renderer.setSubtitleTrack(image)
            assertScale(1.0)
        }
        renderer.setSubtitleTrack(text)
        assertScale(2.9)
    }

    @Test fun aSizeSetOverAnImageWaitsForTheNextTextTrack() {
        val text = mpv.addSubtitle("ass")
        renderer.setSubtitleTrack(mpv.addSubtitle("hdmv_pgs_subtitle"))
        // Turning the phone, or the size slider.
        renderer.setSubtitleScale(1.5)
        assertScale(1.0)
        renderer.setSubtitleTrack(text)
        assertScale(1.5)
    }

    @Test fun aFileAddedOverAnImageTakesTheTextSize() {
        renderer.setSubtitleScale(2.9)
        renderer.setSubtitleTrack(mpv.addSubtitle("hdmv_pgs_subtitle"))
        renderer.addSubtitleFile("https://server/film.subrip", select = true)
        assertScale(2.9)
    }
}
