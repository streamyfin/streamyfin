package expo.modules.mpvplayer.nativeplayer

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MpvOwnershipTest {
    private val tokens = mutableListOf<Any>()

    /** A claim's token, given back after the test whatever its assertions did. */
    private fun token() = Any().also(tokens::add)

    // The registry is process-wide: a test stopped by a failed assertion must not leave its
    // claims queued in front of the next test's.
    @After
    fun releaseEverything() {
        tokens.forEach(MpvOwnership::cancel)
        tokens.forEach(MpvOwnership::release)
    }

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

    // The subtitle preview in Settings held the renderer until its screen went away, which a
    // screen under the player never does: a remote Play left the native player on its spinner at
    // 0:00, the clip showing through it.
    @Test
    fun aNativePlayerAsksThePreviewToGiveTheRendererUp() {
        val preview = token()
        val player = token()
        var preempted = 0
        var acquired = ""

        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, preview, onPreempted = { preempted++ }) { acquired += "preview " }
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, player) { acquired += "player " }

        assertEquals(1, preempted)
        // The view stops its renderer, which releases the token once mpv is down.
        MpvOwnership.release(preview)
        assertEquals("preview player ", acquired)
        MpvOwnership.release(player)
    }

    // The player is what the viewer asked for: it goes before the previews waiting, or a preview
    // reopened meanwhile would hold the renderer again.
    @Test
    fun aNativePlayerGoesBeforeThePreviewsWaiting() {
        val preview = token()
        val reopenedPreview = token()
        val player = token()
        var acquired = ""

        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, preview, onPreempted = {}) { acquired += "preview " }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, reopenedPreview, onPreempted = {}) { acquired += "reopened " }
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, player) { acquired += "player " }

        MpvOwnership.release(preview)
        assertEquals("preview player ", acquired)
        MpvOwnership.release(player)
        assertEquals("preview player reopened ", acquired)
        MpvOwnership.release(reopenedPreview)
        assertEquals(MpvOwnership.Owner.NONE, MpvOwnership.owner)
    }

    // The JS player's film shares the embedded view with the preview but offers no way to give the
    // renderer up: a native player never stops it, and waits for it to end.
    @Test
    fun aFilmInTheJsPlayerKeepsTheRenderer() {
        val film = token()
        val player = token()
        var acquired = ""

        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, film) { acquired += "film " }
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, player) { acquired += "player " }

        assertEquals("film ", acquired)
        assertEquals(MpvOwnership.Owner.EMBEDDED_VIEW, MpvOwnership.owner)
        MpvOwnership.release(film)
        assertEquals("film player ", acquired)
        MpvOwnership.release(player)
    }

    // The JS player opened over the preview (a remote Play with the JS player chosen) waited
    // behind it the same way: a film comes before the previews too.
    @Test
    fun aFilmInTheJsPlayerAsksThePreviewToGiveTheRendererUp() {
        val preview = token()
        val reopenedPreview = token()
        val film = token()
        var preempted = 0
        var acquired = ""

        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, preview, onPreempted = { preempted++ }) { acquired += "preview " }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, reopenedPreview, onPreempted = {}) { acquired += "reopened " }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, film) { acquired += "film " }

        assertEquals(1, preempted)
        MpvOwnership.release(preview)
        assertEquals("preview film ", acquired)
        MpvOwnership.release(film)
        assertEquals("preview film reopened ", acquired)
    }

    // Nor does a native player go before a film waiting its turn, only before the previews after it.
    @Test
    fun aNativePlayerKeepsItsTurnBehindAFilmWaiting() {
        val preview = token()
        val film = token()
        val laterPreview = token()
        val player = token()
        var acquired = ""

        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, preview, onPreempted = {}) { acquired += "preview " }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, film) { acquired += "film " }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, laterPreview, onPreempted = {}) { acquired += "later " }
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, player) { acquired += "player " }

        MpvOwnership.release(preview)
        MpvOwnership.release(film)
        MpvOwnership.release(player)
        assertEquals("preview film player later ", acquired)
        MpvOwnership.release(laterPreview)
    }

    // A player closing hands the renderer to the next one: they go in turn, nothing is preempted.
    @Test
    fun aNativePlayerWaitsForThePlayerBeforeIt() {
        val closing = token()
        val next = token()
        var preempted = 0
        var acquired = ""

        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, closing, onPreempted = { preempted++ }) { acquired += "closing " }
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, next) { acquired += "next " }

        assertEquals(0, preempted)
        MpvOwnership.release(closing)
        assertEquals("closing next ", acquired)
        MpvOwnership.release(next)
    }

    // An audio track gives mpv up to a video at once: the video waits only for the audio teardown.
    @Test
    fun aVideoClaimPreemptsAnAudioOwner() {
        val audio = token()
        val video = token()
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
        val video = token()
        val audio = token()
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, video) {}

        assertFalse(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, audio) {})

        MpvOwnership.release(video)
        assertEquals(MpvOwnership.Owner.NONE, MpvOwnership.owner)
    }

    // The subtitle preview in Settings is a silent clip: opened over the music, it plays beside it.
    @Test
    fun aPreviewPlaysBesideTheAudio() {
        val audio = token()
        val preview = token()
        var preempted = 0
        var acquired = ""

        assertTrue(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, audio) { preempted++ })
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, preview, onPreempted = {}) { acquired += "preview" }

        assertEquals("preview", acquired)
        assertEquals(0, preempted)
    }

    @Test
    fun theAudioStartsWhileAPreviewPlays() {
        val preview = token()
        val audio = token()
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, preview, onPreempted = {}) {}

        assertTrue(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, audio) {})
        assertFalse(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, token()) {})
    }

    // A player over both: each is asked once, and the player waits for the two of them.
    @Test
    fun aPlayerWaitsForTheAudioAndThePreview() {
        val audio = token()
        val preview = token()
        val nextPreview = token()
        val player = token()
        var asked = ""
        var acquired = ""

        assertTrue(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, audio) { asked += "audio " })
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, preview, onPreempted = { asked += "preview " }) {}
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, player) { acquired += "player " }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, nextPreview, onPreempted = {}) { acquired += "preview " }
        assertEquals("preview audio ", asked)

        MpvOwnership.release(preview)
        assertEquals("", acquired)
        // Nor does the music start again in front of the player.
        MpvOwnership.release(audio)
        assertEquals("player ", acquired)
        assertFalse(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, token()) {})

        MpvOwnership.release(player)
        assertEquals("player preview ", acquired)
        assertEquals("preview audio ", asked)
    }

    // The player went away before the audio stopped: the preview behind it no longer waits.
    @Test
    fun aPlayerCancelledWhileTheAudioStopsLetsThePreviewStart() {
        val audio = token()
        val player = token()
        val preview = token()
        var acquired = ""
        assertTrue(MpvOwnership.tryClaim(MpvOwnership.Owner.AUDIO, audio) {})
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, player) { acquired += "player" }
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, preview, onPreempted = {}) { acquired += "preview" }

        MpvOwnership.cancel(player)
        assertEquals("preview", acquired)
    }
}
