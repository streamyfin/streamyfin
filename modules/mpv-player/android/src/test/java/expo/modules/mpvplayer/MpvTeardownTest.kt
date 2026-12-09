package expo.modules.mpvplayer

import org.junit.Assert.*
import org.junit.Test

class MpvTeardownTest {
    private val steps = mutableListOf<String>()
    private val errors = mutableListOf<String>()

    private inner class FakeHandle(private val failing: Set<String> = emptySet()) : MpvTeardownHandle {
        private fun step(name: String) {
            steps += name
            if (name in failing) throw IllegalStateException("$name failed")
        }
        override fun setOptionString(name: String, value: String): Int = 0.also { step("$name=$value") }
        override fun command(cmd: Array<String>) = step(cmd.joinToString(" "))
        override fun removeObserver(observer: MPVLib.EventObserver) = step("removeObserver")
        override fun detachSurface() = step("detachSurface")
        override fun destroy() = step("destroy")
    }

    private val observer = object : MPVLib.EventObserver {
        override fun eventProperty(property: String) {}
        override fun eventProperty(property: String, value: Long) {}
        override fun eventProperty(property: String, value: Boolean) {}
        override fun eventProperty(property: String, value: String) {}
        override fun eventProperty(property: String, value: Double) {}
        override fun event(eventId: Int) {}
    }

    private fun tearDown(handle: MpvTeardownHandle) =
        tearDownMpv(handle, observer, release = { steps += "release" }, logError = { errors += it })

    // Every player left its mpv allocated until the process ended: the native side
    // holds the Java object until destroy(), which nothing called.
    @Test fun theHandleIsDestroyedOnceTheNextPlayerMayStart() {
        tearDown(FakeHandle())
        assertEquals(
            listOf("force-window=no", "stop", "removeObserver", "detachSurface", "release", "destroy"),
            steps,
        )
        assertEquals(emptyList<String>(), errors)
    }

    @Test fun aFailingStepStillReleasesAndDestroys() {
        tearDown(FakeHandle(failing = setOf("stop", "detachSurface")))
        assertEquals(listOf("release", "destroy"), steps.takeLast(2))
        assertEquals(2, errors.size)
    }

    @Test fun aFailingDestroyIsLoggedAfterTheRelease() {
        tearDown(FakeHandle(failing = setOf("destroy")))
        assertEquals(listOf("release", "destroy"), steps.takeLast(2))
        assertEquals(listOf("Error destroying mpv: destroy failed"), errors)
    }
}
