package expo.modules.mpvplayer.cast

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.content.res.Resources
import com.google.android.gms.common.ConnectionResult
import expo.modules.mpvplayer.R
import expo.modules.mpvplayer.cast.CastReceiverChannel.BETA
import expo.modules.mpvplayer.cast.CastReceiverChannel.STABLE
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

// The channel decides which receiver the SDK launches, read before any JS runs: a stored choice wins, then the
// build's default, then stable, and a channel never borrows another one's receiver.
@RunWith(RobolectricTestRunner::class)
class CastReceiverChannelsTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val prefs: SharedPreferences = context.getSharedPreferences("streamyfin_cast", Context.MODE_PRIVATE)
    // The ids handed to the SDK, one per call of `apply`.
    private val applied = mutableListOf<String>()

    @Before
    fun clearTheStoredChoice() {
        prefs.edit().clear().commit()
    }

    @Test
    fun followsTheBuildDefaultWhileNothingIsStored() = assertEquals(BETA, CastReceiverChannels.channel(null, "beta"))

    @Test
    fun aStoredChoiceOutlivesANewDefault() = assertEquals(STABLE, CastReceiverChannels.channel("stable", "beta"))

    @Test
    fun unknownStoredChannelFallsBackToTheBuildDefault() {
        for (stored in listOf("canary", "", "Beta")) assertEquals(stored, BETA, CastReceiverChannels.channel(stored, "beta"))
    }

    @Test
    fun anUnknownDefaultIsStable() {
        assertEquals(STABLE, CastReceiverChannels.channel(null, "canary"))
        assertEquals(STABLE, CastReceiverChannels.channel(null, null))
    }

    @Test
    fun eachChannelHasItsOwnId() {
        assertEquals(STABLE_ID, CastReceiverChannels.appId(STABLE, STABLE_ID, BETA_ID))
        assertEquals(BETA_ID, CastReceiverChannels.appId(BETA, STABLE_ID, BETA_ID))
    }

    @Test
    fun readsTheStoredChannelFromItsPreferences() {
        prefs.edit().putString("receiver_channel", "beta").commit()
        assertEquals(BETA, CastReceiverChannels.current(moduleContext()))
    }

    // getString() on a value of another type throws: a damaged copy must read as no choice.
    @Test
    fun aStoredValueOfAnotherTypeIsIgnored() {
        prefs.edit().putInt("receiver_channel", 1).commit()
        assertEquals(STABLE, CastReceiverChannels.current(moduleContext()))
    }

    // The module's own resources are empty: only the app's config plugin names a receiver.
    @Test
    fun theModuleAloneCarriesNoReceiver() = assertEquals("", CastReceiverChannels.currentAppId(moduleContext()))

    // Cast needs a receiver to launch: without one it is unavailable, whatever Play Services says.
    @Test
    fun castIsUnavailableWithoutAReceiver() {
        assertFalse(CastSupport.isAvailable(isTelevision = false, playServices = ConnectionResult.SUCCESS, appId = ""))
        assertTrue(CastSupport.isAvailable(isTelevision = false, playServices = ConnectionResult.SUCCESS, appId = STABLE_ID))
        assertFalse(CastSupport.isAvailable(isTelevision = true, playServices = ConnectionResult.SUCCESS, appId = STABLE_ID))
    }

    @Test fun storingAnotherChannelAppliesItsId() {
        assertEquals(BETA, CastReceiverChannels.store(prefs, "beta", "stable", STABLE_ID, BETA_ID) { applied += it })
        assertEquals(listOf(BETA_ID), applied)
        assertEquals("beta", prefs.getString("receiver_channel", null))
    }

    // The start-up copy runs on every launch: the same channel must not end a cast in progress.
    @Test fun storingTheSameChannelLeavesTheSdkAlone() {
        prefs.edit().putString("receiver_channel", "beta").commit()
        CastReceiverChannels.store(prefs, "beta", "stable", STABLE_ID, BETA_ID) { applied += it }
        prefs.edit().clear().commit()
        CastReceiverChannels.store(prefs, null, "beta", STABLE_ID, BETA_ID) { applied += it }
        assertTrue(applied.isEmpty())
    }

    @Test fun clearingTheChoiceFollowsTheBuildDefaultAgain() {
        prefs.edit().putString("receiver_channel", "beta").commit()
        assertEquals(STABLE, CastReceiverChannels.store(prefs, null, "stable", STABLE_ID, BETA_ID) { applied += it })
        assertFalse(prefs.contains("receiver_channel"))
        assertEquals(listOf(STABLE_ID), applied)
    }

    @Test fun anUnknownNameClearsTheChoice() {
        assertEquals(STABLE, CastReceiverChannels.store(prefs, "canary", "stable", STABLE_ID, BETA_ID) { applied += it })
        assertFalse(prefs.contains("receiver_channel"))
    }

    // Two channels on one receiver, as before the switch: changing channel changes nothing on the TV.
    @Test fun twoChannelsOnTheSameIdNeverTouchTheSdk() {
        CastReceiverChannels.store(prefs, "beta", "stable", STABLE_ID, STABLE_ID) { applied += it }
        assertTrue(applied.isEmpty())
    }

    private companion object {
        val STABLE_ID = "A".repeat(8)
        val BETA_ID = "B".repeat(8)
    }

    // Robolectric runs this module without its resources (build.gradle says why), so the module's own strings are
    // read from the file the build packages and answered by the context the code reads them from.
    private fun moduleContext(): Context {
        val strings = moduleStrings()
        val base = context.resources
        @Suppress("DEPRECATION")
        val resources = object : Resources(base.assets, base.displayMetrics, base.configuration) {
            override fun getString(id: Int): String =
                strings[id] ?: throw Resources.NotFoundException("String resource ID #0x${Integer.toHexString(id)}")
        }
        return object : ContextWrapper(context) {
            override fun getResources(): Resources = resources
        }
    }

    private fun moduleStrings(): Map<Int, String> {
        val ids = mapOf(
            "streamyfin_cast_stable_app_id" to R.string.streamyfin_cast_stable_app_id,
            "streamyfin_cast_beta_app_id" to R.string.streamyfin_cast_beta_app_id,
            "streamyfin_cast_default_channel" to R.string.streamyfin_cast_default_channel,
        )
        val file = File(System.getProperty("castReceiverStrings") ?: error("castReceiverStrings is set by build.gradle"))
        val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).getElementsByTagName("string")
        val values = (0 until nodes.length).map(nodes::item).associate { node ->
            node.attributes.getNamedItem("name").nodeValue to node.textContent
        }
        return ids.entries.associate { (name, id) -> id to (values[name] ?: error("$name is missing from ${file.name}")) }
    }
}
