package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MpvOwnershipTest {
    @Test
    fun cancelsQueuedClaims() {
        val first = Any()
        val cancelled = Any()
        val next = Any()
        var acquired = ""

        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, first) { acquired += "first" }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, cancelled) { acquired += "cancelled" }
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, next) { acquired += "next" }

        MpvOwnership.cancel(cancelled)
        MpvOwnership.release(first)

        assertEquals("firstnext", acquired)
        assertEquals(MpvOwnership.Owner.NATIVE_SESSION, MpvOwnership.owner)
        MpvOwnership.release(next)
    }

    @Test
    fun serializesClaimsAndIgnoresStaleReleases() {
        val first = Any()
        val second = Any()
        var acquired = ""

        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, first) { acquired += "first" }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, second) { acquired += "second" }

        assertEquals("first", acquired)
        assertEquals(MpvOwnership.Owner.EMBEDDED_VIEW, MpvOwnership.owner)

        MpvOwnership.release(Any())
        assertEquals("first", acquired)

        MpvOwnership.release(first)
        assertEquals("firstsecond", acquired)
        assertEquals(MpvOwnership.Owner.EMBEDDED_VIEW, MpvOwnership.owner)

        MpvOwnership.release(second)
        assertEquals(MpvOwnership.Owner.NONE, MpvOwnership.owner)
    }

    // An audio track gives mpv up to a video at once: the video waits only for the audio teardown.
    @Test
    fun aVideoClaimPreemptsAnAudioOwner() {
        val audio = Any()
        val video = Any()
        var preempted = 0
        var acquired = ""

        assertTrue(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, audio) { preempted++ })
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, video) { acquired += "video" }

        assertEquals(1, preempted)
        assertEquals("", acquired)
        assertEquals(MpvOwnership.Owner.AUDIO, MpvOwnership.owner)

        MpvOwnership.release(audio)
        assertEquals("video", acquired)
        assertEquals(MpvOwnership.Owner.NATIVE_SESSION, MpvOwnership.owner)
        assertEquals(1, preempted)
        MpvOwnership.release(video)
    }

    // A play never queues behind a video: it is refused, and nothing takes mpv when the video ends.
    @Test
    fun audioNeverWaitsBehindAVideo() {
        val video = Any()
        val audio = Any()
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, video) {}

        assertFalse(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, audio) {})

        MpvOwnership.release(video)
        assertEquals(MpvOwnership.Owner.NONE, MpvOwnership.owner)
    }
}
