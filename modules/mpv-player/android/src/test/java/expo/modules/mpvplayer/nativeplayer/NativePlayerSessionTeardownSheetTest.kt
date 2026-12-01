package expo.modules.mpvplayer.nativeplayer

import androidx.activity.ComponentActivity
import expo.modules.mpvplayer.cast.output.OutputPickerPresenter
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The module destroyed with its activity still alive (a JS reload) tears the player down at once: the hand-off
// sheet the player opened must go with it, or its Play on reaches a player that is gone.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativePlayerSessionTeardownSheetTest {
    @After
    fun closeSheet() = OutputPickerPresenter.dismiss()

    @Test
    fun anImmediateTeardownClosesThePlayersSheet() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val session = NativePlayerSession(emit = { _, _ -> }, onTornDown = {}, presenterProvider = { activity })
        // The activity present() would hold, without composing a player Robolectric cannot draw.
        NativePlayerSession::class.java.getDeclaredField("hostActivity")
            .apply { isAccessible = true }.set(session, activity)
        OutputPickerPresenter.present(activity, anchor = null, playingHere = "Film", handOff = true, onHandOff = {}) {}
        assertTrue(OutputPickerPresenter.isPresented)

        // Read before the main looper runs: the sheet left open would compose then, which Robolectric cannot.
        session.teardownImmediately()

        assertFalse(OutputPickerPresenter.isPresented)
    }
}
