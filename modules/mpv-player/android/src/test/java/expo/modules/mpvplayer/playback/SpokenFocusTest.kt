package expo.modules.mpvplayer.playback

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * Android ducks music and films by itself when a prompt takes the focus for a moment. Spoken content
 * (a book) it leaves to the app, as a voice under directions is lost: the controller pauses it and the
 * focus coming back resumes it.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SpokenFocusTest {
    private class Target(override var focusContentType: Int) : MediaPlaybackTarget {
        var interruptionPauses = 0
        var resumes = 0
        val ducks = mutableListOf<Int?>()
        override var isPlaying = true
        override var pauseInFlight = false
        override val isBuffering = false
        override val positionSeconds = 0.0
        override val durationSeconds = 0.0
        override val playbackSpeed = 1.0
        override val nowPlaying: NowPlayingInfo? = null
        override val isNetworkSource = false
        override fun play() {}
        override fun pause() {}
        override fun pauseForInterruption() {
            interruptionPauses++
        }
        override fun resumeAfterInterruption() {
            resumes++
        }
        override fun duck(percent: Int?) {
            ducks += percent
        }
        override fun seekTo(seconds: Double) {}
        override fun seekBy(seconds: Double) {}
    }

    private val app = RuntimeEnvironment.getApplication()
    private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun lastRequest() = shadowOf(audio).lastAudioFocusRequest

    @Test
    fun spokenContentAsksToBeToldInsteadOfDucked() {
        val book = MediaPlaybackController(app, Target(AudioAttributes.CONTENT_TYPE_SPEECH), "Test").also { it.start() }
        assertTrue(lastRequest().audioFocusRequest.willPauseWhenDucked())
        book.release()

        val music = MediaPlaybackController(app, Target(AudioAttributes.CONTENT_TYPE_MUSIC), "Test").also { it.start() }
        assertFalse(lastRequest().audioFocusRequest.willPauseWhenDucked())
        music.release()
    }

    @Test
    fun aDuckableLossPausesSpokenContentAndTheFocusBackResumesIt() {
        val target = Target(AudioAttributes.CONTENT_TYPE_SPEECH)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        val listener = lastRequest().listener

        listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
        listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
        idle()

        assertEquals(1, target.interruptionPauses)
        assertEquals(1, target.resumes)
        assertEquals(emptyList<Int?>(), target.ducks)
        controller.release()
    }

    @Test
    fun aDuckableLossStillDucksAFilm() {
        val target = Target(AudioAttributes.CONTENT_TYPE_MOVIE)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        val listener = lastRequest().listener

        listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
        listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
        idle()

        assertEquals(listOf(30, null), target.ducks)
        assertEquals(0, target.interruptionPauses)
        assertEquals(0, target.resumes)
        controller.release()
    }

    // The pause for a prompt reaches the player after a state it published while still playing: that
    // state must not ask for the focus again, which would take it back from the prompt. The request is
    // refused here, so a request made shows as a second pause.
    @Test
    fun aStatePublishedBeforeTheInterruptionPauseLeavesTheFocusToThePrompt() {
        val target = Target(AudioAttributes.CONTENT_TYPE_SPEECH)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        shadowOf(audio).setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)

        lastRequest().listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
        idle()
        controller.updatePlaybackState()

        assertEquals(1, target.interruptionPauses)
        controller.release()
    }

    // Once the player reported the pause, a play (the user's, during a call) asks for the focus again,
    // and the call keeping it pauses the player.
    @Test
    fun aPlayAfterTheInterruptionPauseAsksForTheFocusAgain() {
        val target = Target(AudioAttributes.CONTENT_TYPE_SPEECH)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        lastRequest().listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        idle()
        target.isPlaying = false
        controller.updatePlaybackState()

        shadowOf(audio).setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
        target.isPlaying = true
        controller.updatePlaybackState()

        assertEquals(2, target.interruptionPauses)
        controller.release()
    }

    // Paused when a call comes, the player has no pause to report. A play during the call asks for the
    // focus, and the call keeping it pauses the player, instead of playing over the call.
    @Test
    fun aPlayDuringACallThatCameWhilePausedAsksForTheFocus() {
        val target = Target(AudioAttributes.CONTENT_TYPE_SPEECH)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        target.isPlaying = false
        controller.updatePlaybackState()
        lastRequest().listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(5))

        shadowOf(audio).setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
        target.isPlaying = true
        controller.updatePlaybackState()

        assertEquals(2, target.interruptionPauses)
        controller.release()
    }

    // A play right behind the interruption pause can reach the controller merged with it, as one state
    // that still says it plays. Once the pause had time to come back, a player still playing asks for
    // the focus, and the call keeping it pauses the player.
    @Test
    fun aPlayMergedWithTheInterruptionPauseAsksForTheFocusOnceThePauseHadTimeToComeBack() {
        val target = Target(AudioAttributes.CONTENT_TYPE_SPEECH)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        lastRequest().listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        idle()
        shadowOf(audio).setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
        controller.updatePlaybackState()
        assertEquals(1, target.interruptionPauses)

        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(MediaPlaybackController.INTERRUPTION_PAUSE_WAIT_MS))

        assertEquals(2, target.interruptionPauses)
        controller.release()
    }

    // A player slow to carry out the pause still reads playing at the bound, and says its pause is on its way:
    // that state is the one from before the loss, and asking for the focus for it would take the focus from the
    // app that holds it. The request is refused here, so a request made shows as a second pause.
    @Test
    fun aPauseStillOnItsWayAtTheBoundLeavesTheFocusToTheOtherApp() {
        val target = Target(AudioAttributes.CONTENT_TYPE_MUSIC)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        lastRequest().listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
        target.pauseInFlight = true
        shadowOf(audio).setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(5))
        assertEquals(1, target.interruptionPauses)

        // The pause lands.
        target.pauseInFlight = false
        target.isPlaying = false
        controller.updatePlaybackState()

        assertEquals(1, target.interruptionPauses)
        controller.release()
    }

    // The wait goes on while the pause is on its way, and still ends: a play merged behind the pause once it
    // landed asks for the focus at the next bound, and the call keeping it pauses the player.
    @Test
    fun aPlayMergedBehindAPauseThatCameLateAsksForTheFocusAtTheNextBound() {
        val target = Target(AudioAttributes.CONTENT_TYPE_SPEECH)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        lastRequest().listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        target.pauseInFlight = true
        shadowOf(audio).setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(MediaPlaybackController.INTERRUPTION_PAUSE_WAIT_MS))
        assertEquals(1, target.interruptionPauses)

        target.pauseInFlight = false
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(MediaPlaybackController.INTERRUPTION_PAUSE_WAIT_MS))

        assertEquals(2, target.interruptionPauses)
        controller.release()
    }

    // Another app takes the focus while a play is on its way to the player, which still reads paused. The
    // play's state must leave the focus to that app: the interruption pause queued behind it pauses the player.
    @Test
    fun aPlayStillOnItsWayAtALossLeavesTheFocusToTheOtherApp() {
        val target = Target(AudioAttributes.CONTENT_TYPE_MUSIC)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        target.isPlaying = false
        controller.updatePlaybackState()
        lastRequest().listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
        idle()

        shadowOf(audio).setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
        target.isPlaying = true
        controller.updatePlaybackState()

        assertEquals(1, target.interruptionPauses)
        controller.release()
    }

    // The content type changed after the first request (music, then a book): asking again describes the book.
    @Test
    fun aFocusAskedAgainDescribesTheContentPlayingNow() {
        val target = Target(AudioAttributes.CONTENT_TYPE_MUSIC)
        val controller = MediaPlaybackController(app, target, "Test").also { it.start() }
        lastRequest().listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
        idle()
        // The loss's pause reaches the player, then a book plays.
        target.isPlaying = false
        controller.updatePlaybackState()

        target.focusContentType = AudioAttributes.CONTENT_TYPE_SPEECH
        target.isPlaying = true
        controller.updatePlaybackState()

        assertEquals(AudioAttributes.CONTENT_TYPE_SPEECH, lastRequest().audioFocusRequest.audioAttributes.contentType)
        assertTrue(lastRequest().audioFocusRequest.willPauseWhenDucked())
        controller.release()
    }
}
