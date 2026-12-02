package expo.modules.mpvplayer.nativeplayer

import android.graphics.Rect
import androidx.activity.ComponentActivity
import expo.modules.kotlin.Promise
import expo.modules.mpvplayer.cast.output.OutputPickerPresenter
import expo.modules.mpvplayer.cast.output.OutputPickerStrings
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The Cast button works while the player loads, before the engine's start callback applies the config: the engine
// waits there for the previous renderer to release its decoder. The sheet opened then came up in English on a phone
// in another language.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativePlayerSessionOutputStringsTest {
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
    private val session = NativePlayerSession(emit = { _, _ -> }, onTornDown = {}, presenterProvider = { activity })
    private val previousRenderer = Any()

    @After
    fun closeSheet() {
        // Before the main looper runs: the sheet and the player would compose then, which Robolectric cannot.
        OutputPickerPresenter.dismiss()
        session.teardownImmediately()
        MpvOwnership.release(previousRenderer)
        OutputPickerPresenter.strings = OutputPickerStrings()
    }

    @Test
    fun theSheetOpenedBeforeTheEngineStartsSpeaksTheConfigsLanguage() {
        val config = PlayerPresentConfigRecord().also {
            it.engine = "exoplayer"
            it.stream.url = "https://media.example/video.mkv"
            it.ui.allowCast = true
            it.ui.outputPickerStrings = mapOf("playOn" to "Lire sur {{name}}")
        }

        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, previousRenderer) {}
        session.present(
            config,
            object : Promise {
                override fun resolve(value: Any?) = Unit

                override fun reject(code: String?, message: String?, cause: Throwable?) = Unit
            },
        )
        session.viewModel.onOutputSheetRequested!!.invoke(Rect())

        assertEquals("Lire sur Salon", OutputPickerPresenter.strings.playOn("Salon"))
    }
}
