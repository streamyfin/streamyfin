package expo.modules.mpvplayer

import org.junit.Assert.assertEquals
import org.junit.Test

class MpvEventForwarderTest {
    private class Recorder : MPVLib.EventObserver {
        val events = mutableListOf<Int>()
        override fun eventProperty(property: String) {}
        override fun eventProperty(property: String, value: Long) {}
        override fun eventProperty(property: String, value: Boolean) {}
        override fun eventProperty(property: String, value: String) {}
        override fun eventProperty(property: String, value: Double) {}
        override fun event(eventId: Int) {
            events.add(eventId)
        }
    }

    // libmpv 1.1 reports the end of a file through eventEndFile() only, and
    // the renderer still reads it as an event().
    @Test
    fun deliversTheEndOfAFileAsAnEvent() {
        val observers = MpvObservers<MPVLib.EventObserver>()
        val recorder = Recorder()
        observers.add(recorder)

        MpvEventForwarder(observers).eventEndFile(MPVLib.MPV_END_FILE_REASON_ERROR, -13)

        assertEquals(listOf(MPVLib.MPV_EVENT_END_FILE), recorder.events)
    }

    @Test
    fun deliversOtherEventsUnchanged() {
        val observers = MpvObservers<MPVLib.EventObserver>()
        val recorder = Recorder()
        observers.add(recorder)

        MpvEventForwarder(observers).event(MPVLib.MPV_EVENT_FILE_LOADED)

        assertEquals(listOf(MPVLib.MPV_EVENT_FILE_LOADED), recorder.events)
    }

    // The audio engine tells an end from an error by the reason.
    @Test
    fun anObserverThatAsksGetsTheReason() {
        val observers = MpvObservers<MPVLib.EventObserver>()
        val reasons = mutableListOf<Pair<Int, Int>>()
        observers.add(object : MPVLib.EventObserver by Recorder() {
            override fun eventEndFile(reason: Int, error: Int) {
                reasons += reason to error
            }
        })

        MpvEventForwarder(observers).eventEndFile(MPVLib.MPV_END_FILE_REASON_ERROR, -13)

        assertEquals(listOf(MPVLib.MPV_END_FILE_REASON_ERROR to -13), reasons)
    }
}
