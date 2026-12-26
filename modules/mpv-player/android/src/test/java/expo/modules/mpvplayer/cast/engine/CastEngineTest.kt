package expo.modules.mpvplayer.cast.engine

import expo.modules.mpvplayer.cast.FakeChannelPort
import expo.modules.mpvplayer.cast.ReceiverChannelHub
import expo.modules.mpvplayer.cast.receiver.ReceiverItem
import expo.modules.mpvplayer.cast.receiver.ReceiverLoadOutcome
import expo.modules.mpvplayer.cast.receiver.ReceiverPlayRequest
import expo.modules.mpvplayer.cast.receiver.ReceiverProtocol
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.RemotePhase
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

// The engine on fake ports: what the receiver reports reaches the chrome once and in plain values,
// and each command takes the channel the receiver honors for it (spec §3.3, §4.1, §6).
@RunWith(RobolectricTestRunner::class)
class CastEngineTest {
    private val ns = ReceiverProtocol.NAMESPACE
    private val hub = ReceiverChannelHub()
    private val port = FakeChannelPort()
    private val media = FakeMedia()
    private val session = FakeSession(media = media)
    private val source = FakeSource(session)
    private val scheduler = ManualScheduler()
    private val delegate = RecordingDelegate()
    private val logs = mutableListOf<String>()
    private var started = 0

    private fun engine(runOnMain: (() -> Unit) -> Unit = { it() }): CastEngine {
        hub.attach(port)
        return CastEngine(SERVER, source, hub, scheduler.schedule, runOnMain, logs::add).also {
            it.delegate = delegate
            it.start(PlayerEngine.Owner.NATIVE_SESSION) { started += 1 }
        }
    }

    /** A started engine whose receiver plays our item, under ps-1 unless [overrides] say otherwise. */
    private fun playing(positionMs: Long = 42_500, vararg overrides: Pair<String, Any?>, hasTextTracks: Boolean = true): CastEngine =
        engine().also { media.report(snapshot(customData = ours(*overrides), hasTextTracks = hasTextTracks), positionMs) }

    private fun commands() = port.sent.map { (_, text) ->
        JSONObject(text).let { it.getString("command") to it.getJSONObject("options").toString() }
    }

    // A transcoded track the receiver cannot seek in, loaded at 30 s: it reports 12.5 s from there.
    private val reloadable = arrayOf(
        "itemId" to "track-1",
        "playSessionId" to "ps-3",
        "canClientSeek" to false,
        "startPositionTicks" to 300_000_000L,
        "runtimeTicks" to 2_400_000_000L,
    )

    // Binding and state

    @Test
    fun startBindsTheConnectedSessionAndStarts() {
        engine()
        assertEquals(1, started)
        assertTrue(media.listener != null)
        assertEquals(1_000L, media.progressIntervalMs)
        assertEquals(1, media.statusRequests)
        assertTrue(hub.isReady(ns))
    }

    @Test
    fun startWithoutAConnectedSessionReportsTheErrorAndNeverStarts() {
        source.current = FakeSession(isConnected = false)
        engine()
        assertEquals(listOf("No connected Cast session"), delegate.errors)
        assertEquals(0, started)
    }

    // A second bind would add the bus listener again, and one stop removes only one of them.
    @Test
    fun aSecondStartBindsNothingMore() {
        val engine = engine()
        engine.start(PlayerEngine.Owner.NATIVE_SESSION) { started += 1 }
        engine.stop()
        port.deliver("""{"type":"playbackerror","message":"NotAllowed"}""")
        assertEquals(emptyList<String>(), delegate.errors)
        assertEquals(1, started)
    }

    @Test
    fun playingPausedAndBufferingReachTheDelegateOnce() {
        engine()
        listOf("playing", "playing", "paused", "buffering").forEach { media.report(snapshot(playerState = it)) }
        assertEquals(listOf(false, true), delegate.pauses)
        assertEquals(listOf(false, true), delegate.loadings)
    }

    @Test
    fun anIdleErrorReportsThePlaybackError() {
        val engine = playing()
        media.report(snapshot(playerState = "idle", idleReason = "error"))
        assertEquals(listOf("The receiver stopped on a playback error"), delegate.errors)
        assertEquals(RemotePhase.STOPPED, engine.phase)
        assertFalse("an error is no stop asked for", engine.stopRequested)
    }

    // Nothing plays once the receiver stops: a stall it stopped on ends the loading.
    @Test
    fun aStallTheReceiverStopsOnEndsTheLoading() {
        playing()
        media.report(snapshot(playerState = "buffering"))
        media.report(snapshot(playerState = "idle", idleReason = "error"))
        assertEquals(listOf(false, true, false), delegate.loadings)
    }

    @Test
    fun canSeekMakesTheEngineReadyToSeekOncePerPlaySession() {
        engine()
        media.report(snapshot())
        media.report(snapshot())
        assertEquals(1, delegate.readyToSeek)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")))
        assertEquals(2, delegate.readyToSeek)
    }

    // Position and duration

    @Test
    fun noPositionBeforeAStatusWithMedia() {
        engine()
        media.tick(5_000)
        assertEquals(emptyList<Double>(), delegate.positions)
    }

    @Test
    fun durationIsTheRuntimeThenTheStreamThenZero() {
        val engine = playing()
        assertEquals(6000.0, engine.duration, 0.0)
        media.report(snapshot(customData = ours("runtimeTicks" to null), streamDurationMs = 120_000))
        assertEquals(120.0, engine.duration, 0.0)
        media.report(snapshot(customData = ours("runtimeTicks" to null), streamDurationMs = -1))
        assertEquals(0.0, engine.duration, 0.0)
    }

    // Transport

    @Test
    fun transportUsesTheMediaChannel() {
        val engine = playing()
        engine.play()
        engine.pause()
        engine.togglePause()
        assertEquals(listOf("play", "pause", "toggle"), media.calls)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
    }

    @Test
    fun transportWithoutAMediaSessionDoesNothing() {
        session.media = null
        val engine = engine()
        engine.play()
        engine.pause()
        engine.togglePause()
        assertEquals(emptyList<String>(), media.calls)
    }

    // Seeks

    @Test
    fun aSeekTheReceiverCanDoGoesThroughTheMediaChannel() {
        val engine = playing()
        engine.seekTo(125.6)
        assertEquals(listOf(125_600L), media.seeks)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
    }

    @Test
    fun aSeekIsIgnoredOnLiveOrIdle() {
        val engine = playing(42_500, "canSeek" to false)
        engine.seekTo(10.0)
        media.report(snapshot(playerState = "idle", idleReason = "canceled"))
        engine.seekTo(10.0)
        assertEquals(emptyList<Long>(), media.seeks)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
    }

    // Vigilance 3: a Seek the receiver reloads for must not jump to the old start plus the new time.
    @Test
    fun aSeekTheReceiverCannotDoHoldsTheTargetUntilTheNewPlaySession() {
        val engine = playing(12_500, *reloadable)
        assertEquals(42.5, engine.currentPosition, 1e-9)
        engine.seekTo(125.6)
        assertEquals("Seek" to """{"position":126}""", commands().last())
        assertEquals(125.6, engine.currentPosition, 1e-9)
        media.tick(13_000)
        assertEquals(125.6, engine.currentPosition, 1e-9)
        media.report(snapshot(customData = ours(*reloadable, "playSessionId" to "ps-4", "startPositionTicks" to 1_260_000_000L)), 500)
        assertEquals(126.5, engine.currentPosition, 1e-9)
        assertFalse(delegate.loadings.last())
    }

    // A stream change for the same item: the status that interrupts the old stream still carries its
    // customData, while the time is the new stream's. The position holds until the new play session.
    @Test
    fun anInterruptedStatusHoldsThePosition() {
        val engine = playing(12_500, *reloadable)
        media.report(snapshot(playerState = "idle", idleReason = "interrupted", customData = ours(*reloadable)), 0)
        assertEquals(42.5, engine.currentPosition, 1e-9)
        media.tick(0)
        assertEquals(42.5, engine.currentPosition, 1e-9)
    }

    @Test
    fun seekToTrackedCompletesWithItsRequestId() {
        val engine = playing()
        engine.seekToTracked(125.6, false, 7)
        media.finishSeek(true)
        assertEquals(emptyList<Pair<Long, Double>>(), delegate.seeksCompleted)
        media.report(snapshot(), 125_600)
        assertEquals(listOf(7L to 125.6), delegate.seeksCompleted)

        media.report(snapshot(customData = ours(*reloadable)), 12_500)
        engine.seekToTracked(126.5, false, 8)
        media.report(snapshot(customData = ours(*reloadable, "playSessionId" to "ps-4", "startPositionTicks" to 1_260_000_000L)), 500)
        assertEquals(listOf(7L to 125.6, 8L to 126.5), delegate.seeksCompleted)
    }

    // Play Services hands a seek's result over after the status that answered it.
    @Test
    fun aTrackedSeekAnsweredBeforeItsResultCompletesAtTheResult() {
        val engine = playing()
        engine.seekToTracked(125.6, false, 7)
        media.report(snapshot(), 125_600)
        media.finishSeek(true)
        assertEquals(listOf(7L to 125.6), delegate.seeksCompleted)
    }

    @Test
    fun seekByAddsToThePositionInTheItem() {
        val engine = playing(42_500)
        engine.seekBy(30.0)
        assertEquals(listOf(72_500L), media.seeks)
    }

    @Test
    fun aReloadThatNeverSettlesGivesUpAfterThirtySeconds() {
        val engine = playing(12_500, *reloadable)
        engine.seekTo(125.6)
        scheduler.advance(29_999)
        assertEquals(emptyList<String>(), delegate.errors)
        scheduler.advance(1)
        assertEquals(listOf("timed_out"), delegate.errors)
        // Back to what the receiver reports: 12.5 s into a stream loaded at 30 s.
        assertEquals(42.5, engine.currentPosition, 1e-9)
    }

    // Tracks and calls that do nothing

    @Test
    fun aSubtitleChangeSendsTheJellyfinIndex() {
        val engine = playing()
        engine.setSubtitleTrack(3)
        engine.disableSubtitles()
        assertEquals(
            listOf("SetSubtitleStreamIndex" to """{"index":3}""", "SetSubtitleStreamIndex" to """{"index":-1}"""),
            commands(),
        )
    }

    // No text track loaded: the receiver would name the index in its reports and show nothing.
    @Test
    fun aSubtitleChangeWithoutTextTracksReloadsThroughPlayNow() {
        val engine = playing(42_500, hasTextTracks = false)
        engine.setSubtitleTrack(3)
        val expected = ReceiverProtocol.playNow(
            SERVER,
            ReceiverPlayRequest(
                items = listOf(ReceiverItem(id = "item-1")),
                startPositionTicks = 425_000_000,
                mediaSourceId = "ms-1",
                audioStreamIndex = 1,
                subtitleStreamIndex = 3,
            ),
        )
        assertEquals(listOf(expected.toString()), port.sent.map { it.second })
    }

    // Sent while the receiver loads, a subtitle is named in its reports and no track turns on (bench, 18/11,
    // 3 times out of 4). Sent at the buffering that follows, it is turned off again: the receiver sets the track
    // its load named once that load completes, after buffering (bench, 18/11, 3 times out of 3). The pick shows
    // at once and goes once the receiver plays.
    @Test
    fun aSubtitlePickedWhileTheReceiverLoadsGoesOnceItPlays() {
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(0)
        assertEquals(emptyList<Pair<String, String>>(), commands())
        assertEquals(0, engine.getCurrentSubtitleTrack())
        media.report(snapshot(playerState = "buffering", customData = ours("subtitleStreamIndex" to -1)), 0)
        assertEquals(emptyList<Pair<String, String>>(), commands())
        assertEquals(0, engine.getCurrentSubtitleTrack())
        media.report(snapshot(customData = ours("subtitleStreamIndex" to 0)), 500)
        assertEquals(listOf("SetSubtitleStreamIndex" to """{"index":0}"""), commands())
        assertEquals(0, engine.getCurrentSubtitleTrack())
    }

    @Test
    fun theLastSubtitlePickedWhileTheReceiverLoadsIsTheOneSent() {
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(0)
        engine.setSubtitleTrack(2)
        media.report(snapshot(customData = ours("subtitleStreamIndex" to -1)), 0)
        assertEquals(listOf("SetSubtitleStreamIndex" to """{"index":2}"""), commands())
    }

    // Whether the receiver has text tracks is known once it has loaded: decided then, not while it loads.
    @Test
    fun aSubtitlePickedWhileLoadingReloadsWhenTheLoadedItemHasNoTextTrack() {
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(3)
        media.report(snapshot(playerState = "buffering", customData = ours("subtitleStreamIndex" to -1), hasTextTracks = false), 0)
        assertEquals(emptyList<Pair<String, String>>(), commands())
        media.report(snapshot(customData = ours("subtitleStreamIndex" to -1), hasTextTracks = false), 0)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        assertEquals(3, JSONObject(port.sent.single().second).getJSONObject("options").getInt("subtitleStreamIndex"))
    }

    // Another play session plays what its own load named, and a stopped item takes no command.
    @Test
    fun aSubtitlePickedWhileLoadingIsDroppedByAnotherPlaySessionOrAStop() {
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(0)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2", "subtitleStreamIndex" to -1)), 0)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(5)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-3", "subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(2)
        media.report(snapshot(playerState = "idle", idleReason = "cancelled", customData = ours("playSessionId" to "ps-3")), 0)
        assertEquals(listOf("SetSubtitleStreamIndex" to """{"index":5}"""), commands())
    }

    // Without autoplay the receiver goes from buffering to paused: that is where its load has completed too.
    @Test
    fun aSubtitlePickedWhileTheReceiverLoadsGoesOnceItIsPaused() {
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(0)
        media.report(snapshot(playerState = "buffering", customData = ours("subtitleStreamIndex" to -1)), 0)
        assertEquals(emptyList<Pair<String, String>>(), commands())
        media.report(snapshot(playerState = "paused", customData = ours("subtitleStreamIndex" to -1)), 0)
        assertEquals(listOf("SetSubtitleStreamIndex" to """{"index":0}"""), commands())
    }

    // Buffering after the receiver has played is a stall, not the load: nothing resets the track there.
    @Test
    fun aSubtitlePickedWhileTheReceiverBuffersAfterPlayingGoesAtOnce() {
        val engine = playing(42_500, "subtitleStreamIndex" to -1)
        media.report(snapshot(playerState = "buffering", customData = ours("subtitleStreamIndex" to -1)), 42_500)
        engine.setSubtitleTrack(0)
        assertEquals(listOf("SetSubtitleStreamIndex" to """{"index":0}"""), commands())
    }

    // The receiver reports the subtitle its load named while it loads: a quality reload sent then carried that
    // one and the pick waiting was lost (bench, 18/11). The reload carries the pick, and nothing else sends it.
    @Test
    fun aReloadSentWhileASubtitlePickWaitsCarriesThePick() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-1")))) {}
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(0)
        port.deliver("""{"type":"playbackstart","data":{"PlayState":{"SubtitleStreamIndex":null,"AudioStreamIndex":1,"PlaySessionId":"ps-1"}}}""")
        assertEquals(0, engine.getCurrentSubtitleTrack())
        media.report(snapshot(playerState = "buffering", customData = ours("subtitleStreamIndex" to -1)), 0)
        media.report(snapshot(customData = ours("subtitleStreamIndex" to -1)), 0)
        assertEquals(listOf("PlayNow", "PlayNow"), commands().map { it.first })
        assertEquals(0, JSONObject(port.sent.last().second).getJSONObject("options").getInt("subtitleStreamIndex"))
        media.report(snapshot(customData = ours("subtitleStreamIndex" to -1)), 0)
        assertEquals(listOf("PlayNow", "PlayNow"), commands().map { it.first })
    }

    // An audio change reloads under a new play session, which plays what its own load named: a subtitle picked while
    // the receiver started went with the old session. The item now plays again with both.
    @Test
    fun anAudioChangeWhileASubtitlePickWaitsCarriesThePick() {
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.setSubtitleTrack(3)
        engine.setAudioTrack(2)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        val options = JSONObject(port.sent.single().second).getJSONObject("options")
        assertEquals(2, options.getInt("audioStreamIndex"))
        assertEquals(3, options.getInt("subtitleStreamIndex"))
        assertEquals(2, engine.getCurrentAudioTrack())
        assertEquals(3, engine.getCurrentSubtitleTrack())
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "audioStreamIndex" to 2, "subtitleStreamIndex" to 3)), 0)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
    }

    @Test
    fun anAudioChangeSendsSetAudioStreamIndexAndWaitsForTheReload() {
        val engine = playing()
        engine.setAudioTrack(2)
        assertEquals(listOf("SetAudioStreamIndex" to """{"index":2}"""), commands())
        assertTrue(delegate.loadings.last())
        media.report(snapshot())
        assertTrue(delegate.loadings.last())
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "audioStreamIndex" to 2)))
        assertFalse(delegate.loadings.last())
    }

    // A track change the channel could not send: the getters keep the track the receiver plays, and
    // the host hears why.
    @Test
    fun aTrackChangeTheChannelCannotSendIsUndoneAndReported() {
        val engine = playing()
        port.sendError = "No Cast session to send on"
        engine.setSubtitleTrack(5)
        engine.setAudioTrack(2)
        assertEquals(3, engine.getCurrentSubtitleTrack())
        assertEquals(1, engine.getCurrentAudioTrack())
        assertEquals(List(2) { "No Cast session to send on" }, delegate.errors)
    }

    // The receiver could not reload for the new audio track, or never said so: the getters go back
    // to the track it plays.
    @Test
    fun anAudioChangeTheReceiverDoesNotLoadIsUndone() {
        val engine = playing()
        engine.setAudioTrack(2)
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertEquals(1, engine.getCurrentAudioTrack())
        engine.setAudioTrack(2)
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        assertEquals(1, engine.getCurrentAudioTrack())
    }

    @Test
    fun aReloadThatSettlesWithoutMediaEndsTheLoading() {
        val engine = playing()
        engine.setAudioTrack(2)
        media.report(snapshot(playerState = "idle", customData = null, hasMedia = false))
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        assertFalse(delegate.loadings.last())
    }

    @Test
    fun trackCommandsWithoutOurMediaSendNothing() {
        val engine = engine()
        media.report(snapshot(customData = null))
        engine.setSubtitleTrack(3)
        engine.disableSubtitles()
        engine.setAudioTrack(2)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
    }

    @Test
    fun trackGettersReadTheBusThenTheCustomData() {
        val engine = playing()
        assertEquals(3, engine.getCurrentSubtitleTrack())
        assertEquals(1, engine.getCurrentAudioTrack())
        port.deliver("""{"type":"playbackprogress","data":{"PlayState":{"SubtitleStreamIndex":5,"AudioStreamIndex":2,"PlaySessionId":"ps-1"}}}""")
        assertEquals(5, engine.getCurrentSubtitleTrack())
        assertEquals(2, engine.getCurrentAudioTrack())
        media.report(snapshot(playerState = "idle", hasMedia = false, customData = null))
        assertEquals(-1, engine.getCurrentSubtitleTrack())
        assertEquals(-1, engine.getCurrentAudioTrack())
        assertEquals(emptyList<Map<String, Any>>(), engine.getSubtitleTracks())
        assertEquals(emptyList<Map<String, Any>>(), engine.getAudioTracks())
        assertEquals(emptyList<Map<String, Any>>(), engine.getChapters())
    }

    @Test
    fun speedStaysAtOneAndLocalOnlyCallsDoNothing() {
        val engine = playing()
        engine.setSpeed(2.0)
        engine.setAudioDelay(1.0)
        engine.setVolumeBoost(150)
        engine.setDialogueBoost(true)
        engine.setMonoDownmix(true)
        engine.addSubtitleFile("https://jellyfin.example.test/sub.vtt", true)
        assertEquals(1.0, engine.getSpeed(), 0.0)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
        assertEquals(emptyList<String>(), media.calls)
    }

    @Test
    fun aUrlLoadIsRefused() {
        val engine = playing()
        engine.load(VideoLoadConfig(url = "https://jellyfin.example.test/stream"))
        assertEquals(listOf("The Cast engine plays Jellyfin items, not URLs"), delegate.errors)
    }

    // Volume, identity, thread and detaching

    @Test
    fun muteAndTargetVolumeUseTheSession() {
        val engine = playing()
        engine.setMute(true)
        engine.setTargetVolume(0.3)
        assertEquals(true, session.muted)
        assertEquals(listOf(0.3), session.volumes)
        source.listener!!.onVolumeChanged(0.25, false)
        assertEquals(0.25, engine.targetVolume!!, 0.0)
    }

    @Test
    fun currentItemIdIsOurCustomDataItem() {
        val engine = playing()
        assertEquals("item-1", engine.currentItemId)
        media.report(snapshot(customData = null))
        assertNull(engine.currentItemId)
    }

    // Vigilance 5: NativePlayerModule calls the track setters from Expo's default queue, where the
    // SDK throws; the engine has to wait for the main thread.
    @Test
    fun aCallFromAnotherThreadWaitsForTheMainThread() {
        val main = MainQueue()
        val engine = engine(main.runOnMain)
        main.runAll()
        media.report(snapshot())
        engine.setSubtitleTrack(3)
        engine.play()
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
        assertEquals(emptyList<String>(), media.calls)
        main.runAll()
        assertEquals(1, port.sent.size)
        assertEquals(listOf("play"), media.calls)
    }

    // Stopping the engine never stops the TV.
    @Test
    fun stopDetachesAndSendsNothing() {
        val engine = playing()
        engine.stop()
        assertNull(media.listener)
        assertEquals(listOf(ns), port.unregistrations)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
        assertFalse("stop" in media.calls)
    }

    @Test
    fun noSentMessageIsLogged() {
        val engine = playing(12_500, *reloadable)
        engine.seekTo(125.6)
        engine.setSubtitleTrack(3)
        engine.setAudioTrack(2)
        assertTrue(port.sent.isNotEmpty())
        assertTrue(logs.isNotEmpty())
        assertFalse(logs.any { "tok-123" in it })
    }

    // Loading

    private val request = ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-1", name = "A film", type = "Movie")))

    private fun CastEngine.loadRecorded(): MutableList<CastLoadResult> =
        mutableListOf<CastLoadResult>().also { results -> load(SERVER, request) { results += it } }

    @Test
    fun aLoadSendsOnePlayNowBuiltByTheProtocol() {
        engine().loadRecorded()
        assertEquals(listOf(ReceiverProtocol.playNow(SERVER, request).toString()), port.sent.map { it.second })
        assertEquals(listOf(true), delegate.loadings)
        assertFalse(logs.any { "tok-123" in it })
    }

    @Test
    fun aLoadWithoutSessionIsNotSent() {
        source.current = null
        val results = engine().loadRecorded()
        assertEquals(listOf(CastLoadResult.NotSent("No connected Cast session")), results)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
    }

    // Review 34: a session that replaced the one JS checked got its play. The load names the session it is meant for,
    // and the engine sends nothing once it is bound to another one.
    @Test
    fun aLoadMeantForAnotherSessionIsNotSent() {
        val results = mutableListOf<CastLoadResult>()
        engine().load(SERVER, request, sessionId = "session-2") { results += it }
        assertEquals(listOf(CastLoadResult.NotSent(ReceiverChannelHub.OTHER_SESSION_ERROR)), results)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
        assertEquals(0, scheduler.pending)
    }

    @Test
    fun aLoadMeantForItsOwnSessionIsSent() {
        engine().load(SERVER, request, sessionId = "session-1") {}
        assertEquals(listOf(ReceiverProtocol.playNow(SERVER, request).toString()), port.sent.map { it.second })
    }

    @Test
    fun aLoadTheChannelCannotSendIsNotSentAndLeavesNoTimer() {
        port.sendError = "receiver busy"
        val results = engine().loadRecorded()
        assertEquals(listOf(CastLoadResult.NotSent("receiver busy")), results)
        assertEquals(0, scheduler.pending)
    }

    @Test
    fun aPendingLoadIsLoadingUntilItSettles() {
        val results = engine().loadRecorded()
        assertEquals(listOf(true), delegate.loadings)
        media.report(snapshot())
        assertEquals(listOf(CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)), results)
        assertEquals(listOf(true, false), delegate.loadings)
    }

    // The host acts on Loaded from the status that settled it, which is the engine's by then.
    @Test
    fun aLoadSettlesOnceItsStatusIsTheEngines() {
        val engine = engine()
        engine.load(SERVER, request) { if (it == CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)) engine.seekTo(30.0) }
        media.report(snapshot())
        assertEquals(listOf(30_000L), media.seeks)
    }

    // Two presses on Play that cross: the first answers superseded and loading never blinks off between them.
    @Test
    fun aSecondLoadSupersedesTheFirst() {
        val engine = engine()
        val first = engine.loadRecorded()
        val second = mutableListOf<CastLoadResult>()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")))) { second += it }
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), first)
        assertEquals(listOf(true), delegate.loadings)
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")))
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)), second)
        assertEquals(listOf("PlayNow", "PlayNow"), commands().map { it.first })
    }

    // The account's server changed under a live engine: nothing is sent then, the next command carries it.
    @Test
    fun aNewServerIsUsedByTheNextCommand() {
        val engine = playing()
        val sent = port.sent.size
        engine.useServer(SERVER.copy(accessToken = "tok-other", maxBitrate = 4_000_000))
        assertEquals(sent, port.sent.size)
        engine.skipToNext()
        val last = JSONObject(port.sent.last().second)
        assertEquals("NextTrack", last.getString("command"))
        assertEquals("tok-other", last.getString("accessToken"))
        assertEquals(4_000_000L, last.getLong("maxBitrate"))
    }

    // The account's server names no cap, which only a load knows (Auto measures at the send): the cap stays the
    // last load's, so a command from the remote screen does not lift it.
    @Test
    fun aServerWithoutACapKeepsTheCapOfTheLastLoad() {
        val engine = engine()
        engine.load(SERVER.copy(maxBitrate = 3_000_000), request) {}
        media.report(snapshot())
        engine.useServer(SERVER.copy(accessToken = "tok-other", maxBitrate = null))
        engine.skipToNext()
        val last = JSONObject(port.sent.last().second)
        assertEquals("tok-other", last.getString("accessToken"))
        assertEquals(3_000_000L, last.getLong("maxBitrate"))
    }

    @Test
    fun aBusErrorOutsideALoadReportsItsWireName() {
        playing()
        port.deliver("""{"type":"playbackerror","message":"NotAllowed"}""")
        assertEquals(listOf("playback_failed"), delegate.errors)
    }

    // The receiver reports a failed PlaybackInfo with one connectionerror: an error that follows
    // another is a failure of its own, a NoCompatibleStream included.
    @Test
    fun anErrorAfterAnotherIsAFailureOfItsOwn() {
        playing()
        port.deliver("""{"type":"connectionerror","message":""}""")
        port.deliver("""{"type":"playbackerror","message":"NoCompatibleStream"}""")
        assertEquals(listOf("playback_info_failed", "playback_failed"), delegate.errors)
    }

    // Reloads and the queue

    @Test
    fun reloadCurrentItemPlaysTheItemAgainWhereItIs() {
        val engine = playing(42_500)
        port.deliver("""{"type":"playbackprogress","data":{"PlayState":{"AudioStreamIndex":2,"SubtitleStreamIndex":5}}}""")
        engine.reloadCurrentItem()
        val expected = ReceiverProtocol.playNow(
            SERVER,
            ReceiverPlayRequest(
                items = listOf(ReceiverItem(id = "item-1")),
                startPositionTicks = 425_000_000,
                mediaSourceId = "ms-1",
                audioStreamIndex = 2,
                subtitleStreamIndex = 5,
            ),
        )
        assertEquals(listOf(expected.toString()), port.sent.map { it.second })
    }

    // A quality change: the item again where it is, under the envelope's new cap.
    @Test
    fun reloadCurrentItemWithAServerSendsItsCap() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        assertEquals(4_000_000L, JSONObject(port.sent.single().second).getLong("maxBitrate"))
    }

    // Between the two streams of a reload the receiver plays nothing: a quality picked then was refused while the
    // menu marked it (bench, 18/11, 2 times out of 2). The last pick goes once the reload on its way has settled and
    // the receiver plays, from where it plays then.
    @Test
    fun aQualityPickedWhileAReloadIsOnItsWayGoesOnceItSettles() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += it }
        assertEquals(1, port.sent.size)
        assertEquals(emptyList<CastLoadResult>(), results)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        scheduler.advance(0)
        assertEquals(1, port.sent.size)
        media.report(snapshot(playerState = "buffering", customData = ours("playSessionId" to "ps-2")), 42_500)
        assertEquals(1, port.sent.size)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")), 42_500)
        assertEquals(listOf(8_000_000L, 4_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        assertEquals(425_000_000L, JSONObject(port.sent.last().second).getJSONObject("options").getLong("startPositionTicks"))
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-3")), 0)
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)), results)
    }

    @Test
    fun onlyTheLastQualityPickedWhileAReloadIsOnItsWayGoes() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += it }
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 2_000_000)) { results += it }
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")), 42_500)
        assertEquals(listOf(8_000_000L, 2_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
    }

    // A subtitle download waits on its reload before it says applied or failed: a load or a detach that drops the
    // reload settles it, or that wait never ends (lot 4 review on #2641).
    @Test
    fun aLoadSettlesTheReloadItReplacesAsSuperseded() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += it }
        val load = engine.loadRecorded()
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")))
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)), load)
    }

    @Test
    fun aDetachSettlesTheReloadOnItsWayAsSuperseded() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += it }
        engine.stop()
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
    }

    // The Jellyfin receiver ends the old stream of a reload as cancelled, not interrupted (bench, 09/12): the reload's
    // settle publishes no stop before the new stream's status is the engine's, or the remote player, which closes on a
    // stop, closes on a quality change.
    private fun assertNoStopAcrossAReloadEndedBy(oldStream: CastMediaSnapshot) {
        val engine = playing(42_500)
        val stops = mutableListOf<Boolean>()
        engine.onStateChanged = { stops += engine.stopRequested }
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        media.report(oldStream, 0)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        assertTrue(stops.isNotEmpty())
        assertEquals(listOf<Boolean>(), stops.filter { it })
        assertEquals(RemotePhase.LOADING, engine.phase)
    }

    @Test
    fun aReloadSettledAfterACancelledStreamPublishesNoStop() =
        assertNoStopAcrossAReloadEndedBy(snapshot(playerState = "idle", idleReason = "cancelled"))

    @Test
    fun aReloadSettledAfterACancelledStreamWithoutMediaPublishesNoStop() =
        assertNoStopAcrossAReloadEndedBy(snapshot(playerState = "idle", idleReason = "cancelled", customData = null, hasMedia = false))

    // The receiver stops the item it plays before it loads the one a NextTrack or a PreviousTrack asks for, as for a
    // reload: the skip publishes no stop before another item's status is the engine's, or the remote player closes on
    // Next (review of #2646).
    private fun assertNoStopAcrossASkipEndedBy(skip: (CastEngine) -> Unit, oldStream: CastMediaSnapshot) {
        val engine = playing(2_000)
        val stops = mutableListOf<Boolean>()
        engine.onStateChanged = { stops += engine.stopRequested }
        skip(engine)
        media.report(oldStream, 0)
        media.report(snapshot(playerState = "loading", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        assertTrue(stops.isNotEmpty())
        assertEquals(listOf<Boolean>(), stops.filter { it })
    }

    @Test
    fun aNextEndedByACancelledStreamPublishesNoStop() =
        assertNoStopAcrossASkipEndedBy(CastEngine::skipToNext, snapshot(playerState = "idle", idleReason = "cancelled"))

    @Test
    fun aPreviousEndedByACancelledStreamWithoutMediaPublishesNoStop() =
        assertNoStopAcrossASkipEndedBy(
            CastEngine::skipToPrevious,
            snapshot(playerState = "idle", idleReason = "cancelled", customData = null, hasMedia = false),
        )

    // A skip is a load on its way: the state says so as it goes, not at the receiver's next status (review of #2646).
    private fun assertASkipPublishesItsLoadingAsItGoes(skip: (CastEngine) -> Unit) {
        val engine = playing(2_000)
        val phases = mutableListOf<RemotePhase>()
        engine.onStateChanged = { phases += engine.phase }
        skip(engine)
        assertEquals(listOf(RemotePhase.LOADING), phases)
    }

    @Test
    fun aNextPublishesItsLoadingAsItGoes() = assertASkipPublishesItsLoadingAsItGoes(CastEngine::skipToNext)

    @Test
    fun aPreviousPublishesItsLoadingAsItGoes() = assertASkipPublishesItsLoadingAsItGoes(CastEngine::skipToPrevious)

    // A skip the receiver never ran, or the channel could not send, holds nothing: a stop from the TV's remote then
    // is a stop.
    @Test
    fun aStopAfterASkipThatNeverLoadedIsAStop() {
        val engine = playing(2_000)
        engine.skipToNext()
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        port.sendError = "No Cast session to send on"
        engine.skipToPrevious()
        media.report(snapshot(playerState = "idle", idleReason = "cancelled"), 0)
        scheduler.advance(CastEngineConstants.STOP_HOLD_MS)
        assertTrue(engine.stopRequested)
    }

    // Another sender's Next stops the item the receiver plays before it loads the next one, and no send of ours
    // explains that stop: it waits a moment for another item, or the remote player closes between two items (bench,
    // 14/12: the next item loaded 1.6 s after the stop).
    private fun assertNoStopAcrossAnotherSendersNextEndedBy(oldStream: CastMediaSnapshot) {
        val engine = playing(2_000)
        val stops = mutableListOf<Boolean>()
        engine.onStateChanged = { stops += engine.stopRequested }
        media.report(oldStream, 0)
        scheduler.advance(CastEngineConstants.STOP_HOLD_MS - 1)
        media.report(snapshot(playerState = "loading", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        scheduler.advance(CastEngineConstants.STOP_HOLD_MS)
        assertTrue(stops.isNotEmpty())
        assertEquals(listOf<Boolean>(), stops.filter { it })
        assertEquals(RemotePhase.LOADING, engine.phase)
    }

    @Test
    fun anotherSendersNextEndedByACancelledStreamPublishesNoStop() =
        assertNoStopAcrossAnotherSendersNextEndedBy(snapshot(playerState = "idle", idleReason = "cancelled"))

    @Test
    fun anotherSendersNextEndedByACancelledStreamWithoutMediaPublishesNoStop() =
        assertNoStopAcrossAnotherSendersNextEndedBy(
            snapshot(playerState = "idle", idleReason = "cancelled", customData = null, hasMedia = false),
        )

    // No other item within the wait: a stop from the TV's remote, heard once the wait is over.
    @Test
    fun aStopNoOtherItemFollowsIsAStopOnceTheWaitIsOver() {
        val engine = playing(2_000)
        val changes = engine.countStateChanges()
        media.report(snapshot(playerState = "idle", idleReason = "cancelled"), 0)
        assertEquals(RemotePhase.STOPPED, engine.phase)
        scheduler.advance(CastEngineConstants.STOP_HOLD_MS - 1)
        assertFalse(engine.stopRequested)
        val before = changes()
        scheduler.advance(1)
        assertTrue(engine.stopRequested)
        assertEquals(before + 1, changes())
    }

    // A quality pick waiting for the stream goes under the account's server named since, at its own cap: the
    // queue kept the server of the pick, and the reload sent the old token (review, 14/12).
    @Test
    fun aQualityPickWaitingForTheStreamGoesUnderTheServerNamedSince() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        engine.useServer(SERVER.copy(accessToken = "tok-new", maxBitrate = 2_000_000))
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")), 42_500)
        val last = JSONObject(port.sent.last().second)
        assertEquals(listOf(8_000_000L, 4_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        assertEquals("tok-new", last.getString("accessToken"))
    }

    // A quality pick waiting for the stream to start, then the TV stops with nothing loaded: the pick is answered
    // and nothing plays again, where it waited for a status that never came (review, 14/12).
    @Test
    fun aQualityPickWaitingWhenTheTvStopsIsAnsweredAndPlaysNothing() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += it }
        media.report(snapshot(playerState = "idle", customData = null, hasMedia = false))
        scheduler.advance(0)
        assertEquals(listOf(8_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        assertTrue(results.single() is CastLoadResult.NotSent)
    }

    // The item a send puts on the TV plays under the cap the menu marks once it has loaded.
    @Test
    fun aQualityPickedWhileALoadIsOnItsWayGoesOnceItSettles() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-1")))) {}
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        media.report(snapshot(playerState = "loading"), 0)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        media.report(snapshot(playerState = "buffering"), 0)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        media.report(snapshot(), 0)
        assertEquals(listOf("PlayNow", "PlayNow"), commands().map { it.first })
        assertEquals(4_000_000L, JSONObject(port.sent.last().second).getLong("maxBitrate"))
    }

    // Settled, a reload's new stream reports 0 until the receiver plays it: a second quality picked then went
    // from the start (bench, 18/11, 3 times out of 3). The position stays where the reload asked for until then.
    @Test
    fun aSettledReloadKeepsItsPositionUntilTheReceiverPlays() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        media.report(snapshot(playerState = "buffering", customData = ours("playSessionId" to "ps-2")), 0)
        media.tick(0)
        assertEquals(42.5, engine.currentPosition, 1e-9)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")), 42_700)
        assertEquals(42.7, engine.currentPosition, 1e-9)
    }

    // A seek while the reloaded stream starts goes elsewhere than the reload's target: the receiver's answer is the
    // place, not the target the position was held on (review, 18/11).
    @Test
    fun aSeekWhileTheReloadedStreamStartsIsWhereThePositionGoes() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        media.report(snapshot(playerState = "buffering", customData = ours("playSessionId" to "ps-2")), 0)
        engine.seekTo(600.0)
        media.report(snapshot(playerState = "buffering", customData = ours("playSessionId" to "ps-2")), 600_000)
        assertEquals(600.0, engine.currentPosition, 1e-9)
    }

    // A quality picked while the receiver still starts the stream of a settled reload, with nothing on its way,
    // went at once and from 0 (bench, 18/11): it waits for the receiver to play, and goes from there.
    @Test
    fun aQualityPickedBeforeTheReloadedStreamPlaysGoesOnceItPlays() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 2_000_000))
        media.report(snapshot(playerState = "buffering", customData = ours("playSessionId" to "ps-2")), 0)
        scheduler.advance(0)
        assertEquals(listOf(8_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")), 42_600)
        assertEquals(listOf(8_000_000L, 2_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        assertEquals(426_000_000L, JSONObject(port.sent.last().second).getJSONObject("options").getLong("startPositionTicks"))
    }

    // A stall after the receiver has played is not a start: the pick goes at once, from where it plays.
    @Test
    fun aQualityPickedWhileTheReceiverStallsGoesAtOnce() {
        val engine = playing(42_500)
        media.report(snapshot(playerState = "buffering"), 42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        assertEquals(listOf(4_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        assertEquals(425_000_000L, JSONObject(port.sent.last().second).getJSONObject("options").getLong("startPositionTicks"))
    }

    // Another send carries the cap of its own envelope, and nothing loaded takes the pick.
    @Test
    fun aQualityPickedWhileAReloadIsOnItsWayIsDroppedByANewLoadOrAFailure() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += it }
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")))) {}
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)

        media.report(snapshot(playerState = "loading", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 8_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += it }
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        media.report(snapshot(playerState = "idle", idleReason = "error", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        scheduler.advance(0)
        assertEquals(listOf("PlayNow", "PlayNow", "PlayNow"), commands().map { it.first })
        assertTrue(results.last() is CastLoadResult.NotSent)
    }

    // The receiver's PlayNow replaces its queue: a reload sends the queue the engine cast, from the
    // item the receiver plays.
    @Test
    fun aReloadKeepsTheQueueTheEngineCast() {
        val engine = engine()
        val album = ReceiverPlayRequest(items = listOf("t-1", "t-2", "t-3").map { ReceiverItem(id = it, type = "Audio") })
        engine.load(SERVER, album) {}
        media.report(snapshot(customData = ours("itemId" to "t-1")), 0)
        engine.enqueue(listOf("t-4"))
        media.report(snapshot(customData = ours("itemId" to "t-2", "playSessionId" to "ps-2")), 5_000)
        engine.reloadCurrentItem()
        val options = JSONObject(port.sent.last().second).getJSONObject("options")
        val items = options.getJSONArray("items")
        assertEquals(listOf("t-1", "t-2", "t-3", "t-4"), (0 until items.length()).map { items.getJSONObject(it).getString("Id") })
        assertEquals(1, options.getInt("startIndex"))
        assertEquals(50_000_000L, options.getLong("startPositionTicks"))
    }

    // A quality change mid-list: the receiver's PlayNow replaces its queue, so the reload under the new cap
    // carries the list the engine cast, from the item the TV plays, where it is.
    @Test
    fun aQualityReloadKeepsTheRestOfTheListAndThePosition() {
        val engine = engine()
        val episodes = ReceiverPlayRequest(items = listOf("e-1", "e-2", "e-3").map { ReceiverItem(id = it) })
        engine.load(SERVER, episodes) {}
        media.report(snapshot(customData = ours("itemId" to "e-1")), 0)
        media.report(snapshot(customData = ours("itemId" to "e-2", "playSessionId" to "ps-2")), 5_000)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        val message = JSONObject(port.sent.last().second)
        val options = message.getJSONObject("options")
        val items = options.getJSONArray("items")
        assertEquals(listOf("e-1", "e-2", "e-3"), (0 until items.length()).map { items.getJSONObject(it).getString("Id") })
        assertEquals(1, options.getInt("startIndex"))
        assertEquals(50_000_000L, options.getLong("startPositionTicks"))
        assertEquals(4_000_000L, message.getLong("maxBitrate"))
    }

    // A subtitle the server just downloaded is not among the receiver's loaded tracks: the item
    // plays again where it is with that one, and the menu checks it at once.
    @Test
    fun aReloadCanCarryASubtitleIndex() {
        val engine = playing(42_500)
        port.deliver("""{"type":"playbackprogress","data":{"PlayState":{"AudioStreamIndex":2,"SubtitleStreamIndex":5}}}""")
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9)
        val expected = ReceiverProtocol.playNow(
            SERVER,
            ReceiverPlayRequest(
                items = listOf(ReceiverItem(id = "item-1")),
                startPositionTicks = 425_000_000,
                mediaSourceId = "ms-1",
                audioStreamIndex = 2,
                subtitleStreamIndex = 9,
            ),
        )
        assertEquals(listOf(expected.toString()), port.sent.map { it.second })
        assertEquals(9, engine.getCurrentSubtitleTrack())
    }

    // The server lists the saved file first, so the audio the TV plays takes a new index too: the reload names that
    // one, the old index now being another language, and the menu checks it at once.
    @Test
    fun aSubtitleReloadCanNameTheAudioByItsNewIndex() {
        val engine = playing(42_500)
        port.deliver("""{"type":"playbackprogress","data":{"PlayState":{"AudioStreamIndex":2,"SubtitleStreamIndex":5}}}""")
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 0, audioStreamIndex = 3)
        val options = JSONObject(port.sent.single().second).getJSONObject("options")
        assertEquals(3, options.getInt("audioStreamIndex"))
        assertEquals(0, options.getInt("subtitleStreamIndex"))
        assertEquals(3, engine.getCurrentAudioTrack())
    }

    // Mid-list, that reload carries the list the engine cast, from the item the TV plays, where it is.
    @Test
    fun thatReloadKeepsTheRestOfTheListAndThePosition() {
        val engine = engine()
        val episodes = ReceiverPlayRequest(items = listOf("e-1", "e-2", "e-3").map { ReceiverItem(id = it) })
        engine.load(SERVER, episodes) {}
        media.report(snapshot(customData = ours("itemId" to "e-1")), 0)
        media.report(snapshot(customData = ours("itemId" to "e-2", "playSessionId" to "ps-2")), 5_000)
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9)
        val options = JSONObject(port.sent.last().second).getJSONObject("options")
        val items = options.getJSONArray("items")
        assertEquals(listOf("e-1", "e-2", "e-3"), (0 until items.length()).map { items.getJSONObject(it).getString("Id") })
        assertEquals(1, options.getInt("startIndex"))
        assertEquals(50_000_000L, options.getLong("startPositionTicks"))
        assertEquals(9, options.getInt("subtitleStreamIndex"))
    }

    // A downloaded subtitle applied while the receiver starts a stream waits its turn, as a quality reload does: sent
    // at once, it went over the stream on its way.
    @Test
    fun aSubtitleReloadWhileTheReceiverStartsWaitsItsTurn() {
        val results = mutableListOf<CastLoadResult>()
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        assertEquals(emptyList<Pair<String, String>>(), commands())
        media.report(snapshot(customData = ours("subtitleStreamIndex" to -1)), 0)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        assertEquals(9, JSONObject(port.sent.single().second).getJSONObject("options").getInt("subtitleStreamIndex"))
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "subtitleStreamIndex" to 9)), 0)
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)), results)
    }

    // A subtitle that waits keeps the audio it named.
    @Test
    fun aSubtitleWaitingKeepsTheAudioItNamed() {
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("audioStreamIndex" to 2)), 0)
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 0, audioStreamIndex = 3)
        media.report(snapshot(customData = ours("audioStreamIndex" to 2)), 0)
        val options = JSONObject(port.sent.single().second).getJSONObject("options")
        assertEquals(3, options.getInt("audioStreamIndex"))
        assertEquals(0, options.getInt("subtitleStreamIndex"))
    }

    // A quality and a downloaded subtitle both waiting go as one reload, under the new cap with the subtitle, and
    // each hears how it went.
    @Test
    fun aQualityAndASubtitleWaitingGoAsOneReload() {
        val results = mutableListOf<String>()
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += "quality $it" }
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += "subtitle $it" }
        media.report(snapshot(customData = ours("subtitleStreamIndex" to -1)), 0)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        val sent = JSONObject(port.sent.single().second)
        assertEquals(4_000_000L, sent.getLong("maxBitrate"))
        assertEquals(9, sent.getJSONObject("options").getInt("subtitleStreamIndex"))
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "subtitleStreamIndex" to 9)), 0)
        val loaded = CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)
        assertEquals(listOf("quality $loaded", "subtitle $loaded"), results)
    }

    // A server named while a quality and a subtitle wait for the stream renews the account of both: the subtitle
    // still goes with the reload, under the new token.
    @Test
    fun aQualityAndASubtitleWaitingGoUnderTheServerNamedSince() {
        val results = mutableListOf<String>()
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours("subtitleStreamIndex" to -1)), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += "quality $it" }
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += "subtitle $it" }
        engine.useServer(SERVER.copy(accessToken = "tok-new", maxBitrate = 2_000_000))
        media.report(snapshot(customData = ours("subtitleStreamIndex" to -1)), 0)
        val sent = JSONObject(port.sent.single().second)
        assertEquals("tok-new", sent.getString("accessToken"))
        assertEquals(4_000_000L, sent.getLong("maxBitrate"))
        assertEquals(9, sent.getJSONObject("options").getInt("subtitleStreamIndex"))
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "subtitleStreamIndex" to 9)), 0)
        val loaded = CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)
        assertEquals(listOf("quality $loaded", "subtitle $loaded"), results)
    }

    // A subtitle waits for the film it was downloaded for: its index is that film's, and names another track, or none,
    // on the one the TV went on to. A quality waiting with it still goes.
    @Test
    fun aSubtitleWaitingIsNotPutOnAnotherFilm() {
        val results = mutableListOf<CastLoadResult>()
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours()), 0)
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        assertEquals(emptyList<Pair<String, String>>(), commands())
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
        assertEquals(0, scheduler.pending)
    }

    @Test
    fun aSubtitleAskedAsAnotherFilmLoadsIsNotPutOnThatFilm() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")))) {}
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        scheduler.advance(0)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
    }

    @Test
    fun aQualityWaitingWithAnotherFilmsSubtitleGoesAlone() {
        val results = mutableListOf<String>()
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours()), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += "quality $it" }
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += "subtitle $it" }
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 0)
        val sent = JSONObject(port.sent.single().second)
        assertEquals(4_000_000L, sent.getLong("maxBitrate"))
        assertEquals(3, sent.getJSONObject("options").getInt("subtitleStreamIndex"))
        assertEquals(listOf("subtitle ${CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)}"), results)
    }

    // The subtitle sheet shows the download in progress until it is answered: a receiver that never plays is an answer
    // too, once a load's time has passed.
    @Test
    fun aSubtitleWaitingForAReceiverThatNeverPlaysTimesOut() {
        val results = mutableListOf<CastLoadResult>()
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours()), 0)
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.TimedOut)), results)
        media.report(snapshot(), 0)
        assertEquals(emptyList<Pair<String, String>>(), commands())
    }

    @Test
    fun aQualityStillGoesOnceTheSubtitleWaitingWithItTimedOut() {
        val results = mutableListOf<String>()
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours()), 0)
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += "subtitle $it" }
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += "quality $it" }
        engine.useServer(SERVER.copy(accessToken = "tok-new"))
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        assertEquals(listOf("subtitle ${CastLoadResult.Settled(ReceiverLoadOutcome.TimedOut)}"), results)
        media.report(snapshot(), 0)
        val sent = JSONObject(port.sent.single().second)
        assertEquals(4_000_000L, sent.getLong("maxBitrate"))
        assertEquals(3, sent.getJSONObject("options").getInt("subtitleStreamIndex"))
    }

    @Test
    fun aSubtitleSentInTimeOrReplacedLeavesNoTimerBehind() {
        val results = mutableListOf<String>()
        val engine = engine()
        media.report(snapshot(playerState = "loading", customData = ours()), 0)
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 8) { results += "first $it" }
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += "second $it" }
        media.report(snapshot(), 0)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "subtitleStreamIndex" to 9)), 0)
        assertEquals(0, scheduler.pending)
        assertEquals(
            listOf(
                "first ${CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)}",
                "second ${CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)}",
            ),
            results,
        )
    }

    // A report the TV sent before it took a subtitle asked for here still names the old one. Taken as the TV's answer,
    // the off it named read as the user's, and the subtitles on mute stayed off (review of #2648).

    private fun reportsSubtitle(index: Int) =
        port.deliver("""{"type":"playbackprogress","data":{"PlayState":{"SubtitleStreamIndex":$index}}}""")

    @Test
    fun anOldReportOfTheTvDoesNotUndoTheSubtitleAskedFor() {
        val engine = playing(42_500, "subtitleStreamIndex" to -1)
        val heard = mutableListOf<Int>()
        engine.onStateChanged = { heard += engine.getCurrentSubtitleTrack() }
        engine.setSubtitleTrack(9)
        reportsSubtitle(-1)
        assertEquals(9, engine.getCurrentSubtitleTrack())
        reportsSubtitle(9)
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS)
        assertEquals(9, engine.getCurrentSubtitleTrack())
        assertEquals(listOf(9), heard.distinct())
        assertEquals(0, scheduler.pending)
    }

    // Once the TV named it, what it reports next is a choice made on the TV.
    @Test
    fun aSubtitleTurnedOffOnTheTvAfterItsReportIsFollowedAtOnce() {
        val engine = playing(42_500, "subtitleStreamIndex" to -1)
        engine.setSubtitleTrack(9)
        reportsSubtitle(9)
        reportsSubtitle(-1)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
    }

    // Turned off on the TV before it ever reported the one asked for: nothing tells that off from an old one, so the
    // phone follows once the wait ends.
    @Test
    fun aSubtitleTurnedOffOnTheTvDuringTheWaitIsFollowedAtItsEnd() {
        val engine = playing(42_500, "subtitleStreamIndex" to 3)
        engine.setSubtitleTrack(9)
        reportsSubtitle(3)
        reportsSubtitle(-1)
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS - 1)
        assertEquals(9, engine.getCurrentSubtitleTrack())
        val changes = engine.countStateChanges()
        scheduler.advance(1)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
        assertEquals(1, changes())
    }

    @Test
    fun aSubtitleAskedForStaysWhenTheTvReportsNothing() {
        val engine = playing(42_500, "subtitleStreamIndex" to -1)
        engine.setSubtitleTrack(9)
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS)
        assertEquals(9, engine.getCurrentSubtitleTrack())
    }

    // The second pick is the one waited for: a report of the first is old too.
    @Test
    fun aReportOfAnEarlierPickDoesNotUndoTheLastOne() {
        val engine = playing(42_500, "subtitleStreamIndex" to -1)
        engine.setSubtitleTrack(9)
        engine.setSubtitleTrack(3)
        reportsSubtitle(9)
        assertEquals(3, engine.getCurrentSubtitleTrack())
        engine.disableSubtitles()
        reportsSubtitle(3)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
        reportsSubtitle(-1)
        assertEquals(0, scheduler.pending)
    }

    // A mute makes the TV report its volume, still naming the subtitle from before the one the mute asked for. A TV that
    // plays names the new one within 1.5 s; paused or stalled it reports nothing more, and the wait ended on the old
    // report: the subtitles on mute gave up and stayed on (bench, 23/12, 2 times out of 2).

    private fun tvIs(state: String) = media.report(snapshot(playerState = state, customData = ours("subtitleStreamIndex" to -1)))

    private fun askedWhile(state: String): CastEngine {
        val engine = playing(42_500, "subtitleStreamIndex" to -1)
        tvIs(state)
        engine.setSubtitleTrack(9)
        reportsSubtitle(-1)
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS * 2)
        return engine
    }

    private fun assertAnOldReportIsNotFollowedWhile(state: String) {
        val engine = askedWhile(state)
        assertEquals(9, engine.getCurrentSubtitleTrack())
        tvIs("playing")
        reportsSubtitle(9)
        assertEquals(9, engine.getCurrentSubtitleTrack())
        assertEquals(0, scheduler.pending)
    }

    @Test
    fun anOldReportOfAPausedTvDoesNotUndoTheSubtitleAskedFor() = assertAnOldReportIsNotFollowedWhile("paused")

    @Test
    fun anOldReportOfAStalledTvDoesNotUndoTheSubtitleAskedFor() = assertAnOldReportIsNotFollowedWhile("buffering")

    @Test
    fun aSubtitleThePausedTvDidNotTakeIsFollowedOnceItPlayedForTheWait() {
        val engine = askedWhile("paused")
        tvIs("playing")
        reportsSubtitle(-1)
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS - 1)
        assertEquals(9, engine.getCurrentSubtitleTrack())
        scheduler.advance(1)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
        assertEquals(0, scheduler.pending)
    }

    // Another phone picked 3 during the pause, and the TV played a moment between two pauses.
    @Test
    fun aShortPlayBetweenTwoPausesDoesNotEndTheWait() {
        val engine = askedWhile("paused")
        tvIs("playing")
        reportsSubtitle(3)
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS - 1)
        tvIs("paused")
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS)
        assertEquals(9, engine.getCurrentSubtitleTrack())
        tvIs("playing")
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS)
        assertEquals(3, engine.getCurrentSubtitleTrack())
    }

    // The sound back in the same pause, or None picked by hand.
    @Test
    fun subtitlesTurnedOffAgainInTheSamePauseStayOff() {
        val engine = askedWhile("paused")
        engine.disableSubtitles()
        reportsSubtitle(9)
        scheduler.advance(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS * 2)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
        tvIs("playing")
        reportsSubtitle(-1)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
        assertEquals(0, scheduler.pending)
    }

    @Test
    fun theWaitOfAPausedTvEndsWithItsPlaySession() {
        val engine = askedWhile("paused")
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-2", "subtitleStreamIndex" to 3)))
        assertEquals(3, engine.getCurrentSubtitleTrack())
        reportsSubtitle(-1)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
        assertEquals(0, scheduler.pending)
    }

    @Test
    fun theWaitOfAPausedTvEndsWithItsSession() {
        val engine = askedWhile("paused")
        source.listener!!.onEnded("session-1", null)
        assertEquals(0, scheduler.pending)
        engine.start(PlayerEngine.Owner.NATIVE_SESSION) {}
        tvIs("playing")
        reportsSubtitle(3)
        assertEquals(3, engine.getCurrentSubtitleTrack())
    }

    // A subtitle the receiver has not loaded goes by a reload: the stream it replaces still reports the old one.
    @Test
    fun anOldReportDuringAReloadDoesNotUndoTheSubtitleAskedFor() {
        val engine = playing(42_500, "subtitleStreamIndex" to -1, hasTextTracks = false)
        engine.setSubtitleTrack(9)
        reportsSubtitle(-1)
        assertEquals(9, engine.getCurrentSubtitleTrack())
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "subtitleStreamIndex" to 9)))
        reportsSubtitle(-1)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
    }

    // The wait belongs to the play session: the next item's reports are followed at once.
    @Test
    fun theWaitForAReportEndsWithItsPlaySession() {
        val engine = playing(42_500, "subtitleStreamIndex" to -1)
        engine.setSubtitleTrack(9)
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-2", "subtitleStreamIndex" to 3)))
        reportsSubtitle(-1)
        assertEquals(-1, engine.getCurrentSubtitleTrack())
        assertEquals(0, scheduler.pending)
    }

    @Test
    fun aNewLoadSupersedesTheReloadWithoutUndoingItsTrack() {
        val engine = playing()
        val results = mutableListOf<CastLoadResult>()
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        engine.loadRecorded()
        media.report(snapshot())
        assertEquals(listOf(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
        assertEquals(9, engine.getCurrentSubtitleTrack())
    }

    @Test
    fun detachingSupersedesTheReload() {
        val engine = playing()
        val results = mutableListOf<CastLoadResult>()
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        engine.stop()
        assertEquals(listOf(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
        assertEquals(9, engine.getCurrentSubtitleTrack())
    }

    // The sheet that asked for that subtitle hears whether the TV played it: a refusal and a message the channel
    // could not send are no success.
    @Test
    fun aSubtitleReloadSaysWhetherTheTvPlayedIt() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "subtitleStreamIndex" to 9)))
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)), results)

        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertTrue((results.last() as CastLoadResult.Settled).outcome is ReceiverLoadOutcome.Failed)

        port.sendError = "No Cast session to send on"
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        assertEquals(CastLoadResult.NotSent("No Cast session to send on"), results.last())
    }

    // Stopped from the TV, nothing is loaded to play again: no PlayNow, and the sheet hears it.
    @Test
    fun aSubtitleReloadWithNothingLoadedSaysSo() {
        val engine = playing(42_500)
        media.report(snapshot(playerState = "idle", idleReason = "cancelled"), 0)
        val results = mutableListOf<CastLoadResult>()
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9) { results += it }
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
        assertTrue(results.single() is CastLoadResult.NotSent)
    }

    // A subtitle reload names no cap, as useServer: the TV keeps the one the last load or reload named.
    @Test
    fun aSubtitleReloadKeepsTheCapTheTvHas() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = null), subtitleStreamIndex = 9)
        assertEquals(8_000_000L, JSONObject(port.sent.single().second).getLong("maxBitrate"))
    }

    // A quality the TV never took leaves it on the cap it plays: a subtitle reload after it sent the refused cap while
    // the menu still marked the one before (review of #2641).
    private fun capOfASubtitleReloadAfter(engine: CastEngine): Long {
        port.sendError = null
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = null), subtitleStreamIndex = 9)
        return JSONObject(port.sent.last().second).getLong("maxBitrate")
    }

    @Test
    fun aQualityReloadTheChannelCannotSendGivesTheCapBack() {
        val engine = playing(42_500)
        port.sendError = "No Cast session to send on"
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        assertEquals(8_000_000L, capOfASubtitleReloadAfter(engine))
    }

    @Test
    fun aQualityReloadTheReceiverFailsGivesTheCapBack() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertEquals(8_000_000L, capOfASubtitleReloadAfter(engine))
    }

    @Test
    fun aQualityReloadThatTimesOutGivesTheCapBack() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        assertEquals(8_000_000L, capOfASubtitleReloadAfter(engine))
    }

    // Only the cap goes back: the account set while the reload was on its way stays.
    @Test
    fun aFailedQualityReloadKeepsTheAccountSetSince() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        engine.useServer(SERVER.copy(accessToken = "tok-new", maxBitrate = null))
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        engine.reloadCurrentItem()
        val sent = JSONObject(port.sent.last().second)
        assertEquals(8_000_000L, sent.getLong("maxBitrate"))
        assertEquals("tok-new", sent.getString("accessToken"))
    }

    // A subtitle downloaded while a quality reload is on its way waits for it: when the TV does not take that quality,
    // the subtitle goes under the cap the TV plays, not the one the pick claimed.
    @Test
    fun aSubtitleReloadOverAQualityReloadOnItsWayGoesUnderTheTvsCap() {
        val results = mutableListOf<CastLoadResult>()
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000)) { results += it }
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = null), subtitleStreamIndex = 9)
        assertEquals(listOf(4_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        scheduler.advance(0)
        assertEquals(listOf(4_000_000L, 8_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        assertEquals(9, JSONObject(port.sent.last().second).getJSONObject("options").getInt("subtitleStreamIndex"))
        assertEquals(1, results.size)
        assertTrue(results.single() is CastLoadResult.Settled)
        assertTrue((results.single() as CastLoadResult.Settled).outcome is ReceiverLoadOutcome.Failed)
    }

    // Only a PlayNow replaces the quality PlayNow already sent. A track message, the next item of the queue that PlayNow
    // gave, or a load the channel refused leave the receiver on it: its cap stays the engine's.
    @Test
    fun anAudioChangeOverAQualityReloadOnItsWayKeepsItsCap() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        engine.setAudioTrack(2)
        assertEquals(4_000_000L, JSONObject(port.sent.last().second).getLong("maxBitrate"))
    }

    @Test
    fun theNextItemOverAQualityReloadOnItsWayKeepsItsCap() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-9")), 0)
        assertEquals(4_000_000L, capOfASubtitleReloadAfter(engine))
    }

    @Test
    fun aRefusedLoadOverASentQualityReloadKeepsItsCap() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        port.sendError = "receiver busy"
        engine.load(SERVER.copy(maxBitrate = 2_000_000), ReceiverPlayRequest(items = listOf(ReceiverItem(id = "x-1")))) {}
        assertEquals(4_000_000L, capOfASubtitleReloadAfter(engine))
    }

    // A pick that waited goes under its own cap: when it fails, the cap goes back to the one the reload before it
    // loaded, not to the one before that.
    @Test
    fun aQueuedQualityReloadThatFailsGivesBackTheCapLoadedBeforeIt() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 6_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")), 42_500)
        assertEquals(listOf(6_000_000L, 4_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertEquals(6_000_000L, capOfASubtitleReloadAfter(engine))
    }

    // A quality and a subtitle that waited go as one reload under the pick's cap: when the TV does not take it, the cap
    // goes back as for a quality alone.
    @Test
    fun aQueuedQualityAndSubtitleThatFailGiveBackTheCapLoadedBeforeThem() {
        val engine = playing(42_500)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 6_000_000))
        media.report(snapshot(playerState = "idle", idleReason = "interrupted"), 0)
        engine.reloadCurrentItem(SERVER.copy(maxBitrate = 4_000_000))
        engine.reloadCurrentItem(SERVER, subtitleStreamIndex = 9)
        media.report(snapshot(playerState = "loading", customData = ours("playSessionId" to "ps-2")), 0)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2")), 42_500)
        assertEquals(listOf(6_000_000L, 4_000_000L), port.sent.map { JSONObject(it.second).getLong("maxBitrate") })
        assertEquals(9, JSONObject(port.sent.last().second).getJSONObject("options").getInt("subtitleStreamIndex"))
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertEquals(6_000_000L, capOfASubtitleReloadAfter(engine))
    }

    // A stop from the TV leaves an idle status that still carries the media, which play() on the
    // media channel cannot resume: Play casts the item again where it stopped. The SDK reports the
    // stream at 0 on that status (Task 14, run 12), so the engine keeps its own position there.
    @Test
    fun playAfterAStopFromTheTvCastsTheItemAgain() {
        val engine = playing(42_500)
        media.report(snapshot(playerState = "idle", idleReason = "cancelled"), 0)
        assertEquals(42.5, engine.currentPosition, 1e-9)
        engine.play()
        val sent = JSONObject(port.sent.single().second)
        assertEquals("PlayNow", sent.getString("command"))
        assertEquals("item-1", sent.getJSONObject("options").getJSONArray("items").getJSONObject(0).getString("Id"))
        assertEquals(425_000_000L, sent.getJSONObject("options").getLong("startPositionTicks"))
        assertEquals(emptyList<String>(), media.calls)
    }

    @Test
    fun playAfterTheItemEndedStartsItAgainFromTheStart() {
        val engine = playing(42_500)
        media.report(snapshot(playerState = "idle", idleReason = "finished"), 60_000)
        engine.togglePause()
        assertEquals(0L, JSONObject(port.sent.single().second).getJSONObject("options").getLong("startPositionTicks"))
        // Played again: the end it waited for is not one.
        scheduler.advance(CastEngineConstants.NEXT_ITEM_WAIT_MS)
        assertEquals(0, delegate.ended)
    }

    // A window the channel could not send is not on the receiver: a reload leaves it out.
    @Test
    fun aPlayLastTheChannelCannotSendStaysOutOfTheReplayQueue() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf("t-1", "t-2").map { ReceiverItem(id = it, type = "Audio") })) {}
        media.report(snapshot(customData = ours("itemId" to "t-1")), 0)
        port.sendError = "No Cast session to send on"
        engine.enqueue(listOf("t-3"))
        port.sendError = null
        engine.reloadCurrentItem()
        val items = JSONObject(port.sent.last().second).getJSONObject("options").getJSONArray("items")
        assertEquals(listOf("t-1", "t-2"), (0 until items.length()).map { items.getJSONObject(it).getString("Id") })
    }

    @Test
    fun queueCommandsReachTheReceiver() {
        val engine = playing(2_000)
        engine.skipToNext()
        engine.skipToPrevious()
        assertEquals(listOf("NextTrack" to "{}", "PreviousTrack" to "{}"), commands())
        engine.enqueue((0 until 250).map { "id-$it" })
        val appended = port.sent.drop(2).map { JSONObject(it.second) }
        assertEquals(listOf("PlayLast", "PlayLast", "PlayLast"), appended.map { it.getString("command") })
        assertEquals(listOf(100, 100, 50), appended.map { it.getJSONObject("options").getJSONArray("items").length() })
        assertEquals("""{"Id":"id-0","IsFolder":false}""", appended.first().getJSONObject("options").getJSONArray("items").getJSONObject(0).toString())
    }

    // The receiver never goes back to the start of the item it plays: past three seconds the engine
    // seeks there, as the chrome's own previous does.
    @Test
    fun aPreviousPastThreeSecondsRestartsTheItem() {
        val engine = playing(42_500)
        engine.skipToPrevious()
        assertEquals(listOf(0L), media.seeks)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
    }

    // An item the receiver cannot seek in has no start to go back to: Previous goes to the item before.
    @Test
    fun aPreviousOnAnItemThatCannotSeekGoesToTheItemBefore() {
        val engine = playing(42_500, "canSeek" to false)
        engine.skipToPrevious()
        assertEquals(listOf("PreviousTrack" to "{}"), commands())
    }

    @Test
    fun aQueueCommandTheChannelCannotSendIsReported() {
        val engine = playing(2_000)
        port.sendError = "No Cast session to send on"
        engine.skipToNext()
        engine.skipToPrevious()
        engine.enqueue(listOf("id-1"))
        assertEquals(List(3) { "No Cast session to send on" }, delegate.errors)
    }

    // The end of an item

    // Vigilance 4: after IDLE + FINISHED the receiver fetches the next item before it buffers.
    @Test
    fun aFinishedItemWithNoNextEndsAfterFifteenSeconds() {
        playing()
        media.report(snapshot(playerState = "idle", idleReason = "finished"))
        scheduler.advance(14_999)
        assertEquals(0, delegate.ended)
        scheduler.advance(1)
        assertEquals(1, delegate.ended)
    }

    @Test
    fun aNextItemWithinTheWaitCancelsTheEnd() {
        playing()
        media.report(snapshot(playerState = "idle", idleReason = "finished"))
        scheduler.advance(5_000)
        media.report(snapshot(playerState = "buffering", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")))
        scheduler.advance(15_000)
        assertEquals(0, delegate.ended)
    }

    private fun finishedLastOf(items: List<ReceiverItem>, hasMedia: Boolean = true): CastEngine {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = items)) {}
        items.forEachIndexed { index, item ->
            media.report(snapshot(customData = ours("itemId" to item.id, "playSessionId" to "ps-$index")), 0)
        }
        val last = ours("itemId" to items.last().id, "playSessionId" to "ps-${items.lastIndex}")
        media.report(snapshot(playerState = "idle", idleReason = "finished", customData = last.takeIf { hasMedia }, hasMedia = hasMedia), 0)
        return engine
    }

    // The receiver has nothing to fetch after the last item of the queue this engine cast: waiting for
    // one held a spinner on Play for fifteen seconds before the end.
    @Test
    fun theLastItemOfTheQueueItCastEndsAtOnce() {
        val engine = finishedLastOf(listOf("e-1", "e-2").map { ReceiverItem(id = it, type = "Episode") })
        scheduler.advance(0)
        assertEquals(RemotePhase.ENDED, engine.phase)
        assertEquals(1, delegate.ended)
    }

    @Test
    fun aLoneEpisodeWithoutItsTypeEndsAtOnce() {
        val engine = finishedLastOf(listOf(ReceiverItem(id = "e-1")), hasMedia = false)
        scheduler.advance(0)
        assertEquals(RemotePhase.ENDED, engine.phase)
        assertEquals(1, delegate.ended)
    }

    // The receiver unfolds a lone typed episode into its series: the next episode is on its way.
    @Test
    fun aLoneEpisodeWithItsTypeWaitsForTheNextOne() {
        val engine = finishedLastOf(listOf(ReceiverItem(id = "e-1", type = "Episode")))
        scheduler.advance(0)
        assertEquals(RemotePhase.BETWEEN, engine.phase)
        scheduler.advance(CastEngineConstants.NEXT_ITEM_WAIT_MS)
        assertEquals(1, delegate.ended)
    }

    @Test
    fun anItemWithOneAfterItInTheQueueWaitsForIt() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf("e-1", "e-2").map { ReceiverItem(id = it, type = "Episode") })) {}
        media.report(snapshot(customData = ours("itemId" to "e-1", "playSessionId" to "ps-0")), 0)
        media.report(snapshot(playerState = "idle", idleReason = "finished", customData = ours("itemId" to "e-1", "playSessionId" to "ps-0")), 0)
        scheduler.advance(0)
        assertEquals(RemotePhase.BETWEEN, engine.phase)
        assertEquals(0, delegate.ended)
    }

    // The session's life

    @Test
    fun aSuspendKeepsTheStateAndShowsLoading() {
        val engine = playing()
        val results = engine.loadRecorded()
        source.listener!!.onSuspended("session-1")
        assertTrue(delegate.loadings.last())
        assertEquals("item-1", engine.currentItemId)
        assertEquals(emptyList<CastLoadResult>(), results)
    }

    @Test
    fun aResumeRebindsTheNewMediaClientAndRefreshes() {
        playing()
        source.listener!!.onSuspended("session-1")
        val media2 = FakeMedia()
        source.listener!!.onResumed(FakeSession(media = media2))
        assertNull(media.listener)
        assertTrue(media2.listener != null)
        assertEquals(1, media2.statusRequests)
    }

    @Test
    fun aResumeOntoAReceiverThatStoppedEndsTheLoading() {
        playing()
        source.listener!!.onSuspended("session-1")
        val media2 = FakeMedia()
        source.listener!!.onResumed(FakeSession(media = media2))
        media2.report(snapshot(playerState = "idle", customData = null, hasMedia = false))
        assertEquals(listOf(false, true, false), delegate.loadings)
    }

    // Vigilance 1: a status the replaced media client had queued arrives after the new binding.
    @Test
    fun aStatusFromTheMediaClientBeforeTheResumeIsIgnored() {
        val engine = playing()
        val pausesBefore = delegate.pauses.toList()
        val stale = media.listener!!
        source.listener!!.onResumed(FakeSession(media = FakeMedia()))
        media.status = snapshot(customData = ours("playSessionId" to "ps-9"), playerState = "paused")
        stale.onStatusUpdated()
        assertEquals(pausesBefore, delegate.pauses)
        assertEquals("item-1", engine.currentItemId)
    }

    // The receiver sends its bus to the last sender that spoke: after a resume, a load's engine has
    // to speak first to hear the receiver again (spec §8, risk 6). The receiver applies the envelope of
    // every message, whatever its command, so it speaks once a status shows an item it cast: on
    // another sender's item, the SetVolume switched the receiver's server and token to this one's.
    @Test
    fun aResumeAfterALoadReclaimsTheBusOnceTheReceiverShowsItsItem() {
        engine().loadRecorded()
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        assertEquals(emptyList<Pair<String, String>>(), port2.sent)
        media.report(snapshot(), 0)
        media.report(snapshot(), 1_000)
        assertEquals(listOf("SetVolume" to "{}"), port2.sent.map { (_, text) -> JSONObject(text).let { it.getString("command") to it.getJSONObject("options").toString() } })
    }

    @Test
    fun aResumeOntoAnotherSendersItemReclaimsNothing() {
        engine().loadRecorded()
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        media.report(snapshot(customData = ours("itemId" to "item-9", "playSessionId" to "ps-9")), 0)
        assertEquals(emptyList<Pair<String, String>>(), port2.sent)
    }

    @Test
    fun aResumeWithoutALoadSendsNothing() {
        playing()
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        assertEquals(emptyList<Pair<String, String>>(), port2.sent)
    }

    @Test
    fun aResumeOnAnotherSessionLosesTheBinding() {
        val engine = playing()
        val lost = mutableListOf<Pair<String?, String?>>()
        engine.bindingListener = CastBindingListener { sessionId, error -> lost += sessionId to error }
        source.listener!!.onResumed(FakeSession(sessionId = "session-2"))
        assertEquals(listOf<Pair<String?, String?>>("session-1" to "The Cast session was replaced"), lost)
    }

    @Test
    fun theSessionEndingSupersedesThePendingLoadAndLosesTheBinding() {
        val engine = playing()
        val lost = mutableListOf<Pair<String?, String?>>()
        engine.bindingListener = CastBindingListener { sessionId, error -> lost += sessionId to error }
        val results = engine.loadRecorded()
        source.listener!!.onEnded("session-1", null)
        assertEquals(listOf(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
        assertEquals(listOf<Pair<String?, String?>>("session-1" to null), lost)
    }

    // Seen on a device (Task 14, run 4): a CastSession forgets its id once the SDK ends it, after a
    // suspend it could not resume. The end may come without an id or with the one the binding had.
    @Test
    fun aSessionThatForgetsItsIdWhenItEndsStillLosesTheBinding() {
        val engine = playing()
        val lost = mutableListOf<Pair<String?, String?>>()
        engine.bindingListener = CastBindingListener { sessionId, error -> lost += sessionId to error }
        source.listener!!.onSuspended("session-1")
        (source.current as FakeSession).sessionId = null
        source.listener!!.onEnded(null, "Network error (7)")
        assertEquals(listOf<Pair<String?, String?>>("session-1" to "Network error (7)"), lost)
        assertTrue(media.listener == null)
    }

    @Test
    fun anEndUnderTheBoundIdLosesTheBindingOnceTheSessionForgotIt() {
        val engine = playing()
        val lost = mutableListOf<Pair<String?, String?>>()
        engine.bindingListener = CastBindingListener { sessionId, error -> lost += sessionId to error }
        (source.current as FakeSession).sessionId = null
        source.listener!!.onEnded("session-1", "Network error (7)")
        assertEquals(listOf<Pair<String?, String?>>("session-1" to "Network error (7)"), lost)
    }

    // The SDK reports every session: another one's suspend or end leaves this binding alone.
    @Test
    fun anotherSessionsSuspendOrEndLeavesTheBinding() {
        val engine = playing()
        val lost = mutableListOf<Pair<String?, String?>>()
        engine.bindingListener = CastBindingListener { sessionId, error -> lost += sessionId to error }
        source.listener!!.onSuspended("session-9")
        source.listener!!.onEnded("session-9", "Network error (7)")
        assertEquals(emptyList<Pair<String?, String?>>(), lost)
        assertEquals(listOf(false), delegate.loadings)
        assertTrue(media.listener != null)
    }

    // A report without an id is the bound session's only once that session forgot its own: iOS reports
    // a session that failed to start without one.
    @Test
    fun aSuspendOrEndWithoutAnIdLeavesABindingWhoseSessionKeepsItsId() {
        val engine = playing()
        val lost = mutableListOf<Pair<String?, String?>>()
        engine.bindingListener = CastBindingListener { sessionId, error -> lost += sessionId to error }
        source.listener!!.onSuspended(null)
        source.listener!!.onEnded(null, "Failed to start")
        assertEquals(emptyList<Pair<String?, String?>>(), lost)
        assertEquals(listOf(false), delegate.loadings)
    }

    // The device proof reads these lines (e2e/suites/cast/README.md): transitions, never a message.
    @Test
    fun logsEachTransitionTheDeviceProofReads() {
        val engine = playing()
        engine.seekTo(10.0)
        engine.setAudioTrack(2)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "audioStreamIndex" to 2)), 10_000)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")))) {}
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-3", "canClientSeek" to false)))
        engine.seekTo(20.0)
        media.report(snapshot(playerState = "idle", idleReason = "finished", customData = null, hasMedia = false))
        source.listener!!.onEnded("session-1", null)
        assertEquals(
            listOf(
                "bound to session session-1 launched=null",
                "status playing playSession=ps-1 playMethod=Transcode canClientSeek=true",
                "seek 10.0 path=media",
                "send SetAudioStreamIndex",
                "reload settled loaded",
                "status playing playSession=ps-2 playMethod=Transcode canClientSeek=true",
                "send PlayNow",
                "status playing playSession=ps-3 playMethod=Transcode canClientSeek=false",
                "load settled loaded",
                "seek 20.0 path=bus",
                "send Seek",
                "idle finished, end of the queue",
                "binding lost session=session-1 error=null",
                "detached from session session-1",
            ),
            logs,
        )
    }

    @Test
    fun receiverIdentityFollowsWhoLaunchedTheReceiverApp() {
        for (launched in listOf(true, false, null)) {
            source.current = FakeSession(media = FakeMedia(), wasLaunched = launched)
            assertEquals(launched, engine().receiverIdentityIsOurs)
        }
    }

    // A skip, or any move of the receiver to another item, while a reload of the old one waits: the
    // reload only settles on a status of its own item, and the position stayed on its target with the
    // loading on for thirty seconds, then reported a timeout.
    @Test
    fun anotherItemOnTheReceiverEndsAReloadOfTheOldOne() {
        val engine = playing(12_500, *reloadable)
        engine.seekTo(125.6)
        engine.skipToNext()
        media.report(snapshot(customData = ours("itemId" to "track-2", "playSessionId" to "ps-4")), 3_000)
        assertEquals(3.0, engine.currentPosition, 1e-9)
        assertFalse(delegate.loadings.last())
        scheduler.advance(30_000)
        assertEquals(emptyList<String>(), delegate.errors)
    }

    // What acts on the item on screen waits for a load on its way: a quality change cast the old item
    // again over the queue the load had just sent, and a track change or a seek reached the old item.
    @Test
    fun theItemCommandsWaitForAPendingLoad() {
        val engine = playing(42_500)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")))) {}
        engine.reloadCurrentItem()
        engine.setAudioTrack(2)
        engine.seekTo(10.0)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
        assertEquals(emptyList<Long>(), media.seeks)
    }

    // After a finished item the receiver fetches the next one of the queue this engine cast: Play in
    // that gap cast the finished item again from its start, racing the receiver's own next.
    @Test
    fun playWhileTheNextItemOfTheQueueIsOnItsWayCastsNothing() {
        val engine = engine()
        val album = ReceiverPlayRequest(items = listOf("t-1", "t-2").map { ReceiverItem(id = it, type = "Audio") })
        engine.load(SERVER, album) {}
        media.report(snapshot(customData = ours("itemId" to "t-1")), 0)
        media.report(snapshot(customData = ours("itemId" to "t-1"), playerState = "idle", idleReason = "finished"), 0)
        port.sent.clear()
        engine.play()
        engine.togglePause()
        assertEquals(emptyList<Pair<String, String>>(), commands())
    }

    // A PlayNow the channel did not take leaves the receiver on its queue, under its server: a reload
    // after it cast the unsent queue's item alone, under the unsent envelope.
    @Test
    fun aLoadThatIsNotSentKeepsTheQueueAndTheServerTheReceiverHas() {
        val engine = engine()
        val album = ReceiverPlayRequest(items = listOf("t-1", "t-2", "t-3").map { ReceiverItem(id = it, type = "Audio") })
        engine.load(SERVER, album) {}
        media.report(snapshot(customData = ours("itemId" to "t-2", "playSessionId" to "ps-2")), 5_000)
        port.sendError = "receiver busy"
        engine.load(SERVER.copy(accessToken = "tok-other"), ReceiverPlayRequest(items = listOf("x-1", "x-2").map { ReceiverItem(id = it) })) {}
        port.sendError = null
        engine.reloadCurrentItem()
        val last = JSONObject(port.sent.last().second)
        val items = last.getJSONObject("options").getJSONArray("items")
        assertEquals(listOf("t-1", "t-2", "t-3"), (0 until items.length()).map { items.getJSONObject(it).getString("Id") })
        assertEquals(1, last.getJSONObject("options").getInt("startIndex"))
        assertEquals("tok-123", last.getString("accessToken"))
    }

    // The account changed while a PlayNow was on its way: the channel refusing it gives the receiver's queue
    // back under the account now in use, not the one the load replaced.
    @Test
    fun aRefusedLoadKeepsTheServerSetWhileItWasOnItsWay() {
        val engine = engine()
        val album = ReceiverPlayRequest(items = listOf("t-1", "t-2").map { ReceiverItem(id = it, type = "Audio") })
        engine.load(SERVER, album) {}
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-1")), 0)
        port.holdResults = true
        port.sendError = "receiver busy"
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "x-1")))) {}
        engine.useServer(SERVER.copy(accessToken = "tok-new"))
        port.holdResults = false
        port.releaseResults()
        port.sendError = null
        engine.reloadCurrentItem()
        val last = JSONObject(port.sent.last().second)
        val items = last.getJSONObject("options").getJSONArray("items")
        assertEquals(listOf("t-1", "t-2"), (0 until items.length()).map { items.getJSONObject(it).getString("Id") })
        assertEquals("tok-new", last.getString("accessToken"))
    }

    // The receiver does not say which copy of an item queued twice it plays: the engine follows the
    // copy it cast and where the queue went, where a reload used to go from the first copy.
    @Test
    fun aReloadOfAnItemQueuedTwiceGoesOnFromTheCopyThatPlays() {
        val engine = engine()
        val queue = listOf("A", "B", "A", "C").map { ReceiverItem(id = it, type = "Audio") }
        engine.load(SERVER, ReceiverPlayRequest(items = queue, startIndex = 2)) {}
        media.report(snapshot(customData = ours("itemId" to "A")), 0)
        engine.reloadCurrentItem()
        assertEquals(2, JSONObject(port.sent.last().second).getJSONObject("options").getInt("startIndex"))
    }

    // A lone episode sent with its type is unfolded by the receiver into the rest of the series (proof of 12/11):
    // the reload of one sent without it must not add one.
    @Test
    fun aReloadOfASingleUntypedEpisodeStaysUntyped() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "e1", name = "Pilot", mediaType = "Video")))) {}
        media.report(snapshot(customData = ours("itemId" to "e1"), hasTextTracks = false), 0)
        engine.setSubtitleTrack(3)
        val items = JSONObject(port.sent.last().second).getJSONObject("options").getJSONArray("items")
        assertEquals(1, items.length())
        assertFalse(items.getJSONObject(0).has("Type"))
    }

    // The bounded list is the whole of what the TV plays: a reload for a track mid-list sends what is left of it.
    @Test
    fun aTrackChangeKeepsTheRestOfTheList() {
        val engine = engine()
        val list = listOf("e1", "e2", "e3").map { ReceiverItem(id = it, type = "Episode", mediaType = "Video") }
        engine.load(SERVER, ReceiverPlayRequest(items = list)) {}
        media.report(snapshot(customData = ours("itemId" to "e1", "playSessionId" to "ps-1"), hasTextTracks = false), 0)
        media.report(snapshot(customData = ours("itemId" to "e2", "playSessionId" to "ps-2"), hasTextTracks = false), 0)
        engine.setSubtitleTrack(3)
        val options = JSONObject(port.sent.last().second).getJSONObject("options")
        val items = options.getJSONArray("items")
        val ids = (0 until items.length()).map { items.getJSONObject(it).getString("Id") }
        assertEquals(listOf("e2", "e3"), ids.drop(options.optInt("startIndex", 0)))
    }

    // A Cast message holds 64 KB: a long list (a disabled still watching preset) goes in a PlayNow of the first
    // window, the rest by PlayLast once the receiver took it, a window at a time.
    @Test
    fun aLongListGoesOutInWindowsOfOneHundred() {
        val engine = engine()
        val ids = (0 until 250).map { "e$it" }
        val results = mutableListOf<CastLoadResult>()
        engine.load(SERVER, ReceiverPlayRequest(items = ids.map { ReceiverItem(id = it, type = "Episode", mediaType = "Video") })) { results += it }
        val playNow = JSONObject(port.sent.single().second).getJSONObject("options").getJSONArray("items")
        assertEquals(ids.take(CastEngineConstants.MAX_QUEUE_ITEMS), (0 until playNow.length()).map { playNow.getJSONObject(it).getString("Id") })
        media.report(snapshot(customData = ours("itemId" to "e0", "playSessionId" to "ps-1")), 0)
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)), results)
        val appended = port.sent.drop(1).map { (_, message) -> JSONObject(message) }
        assertEquals(listOf("PlayLast", "PlayLast"), appended.map { it.getString("command") })
        val windows = appended.map { message ->
            val items = message.getJSONObject("options").getJSONArray("items")
            (0 until items.length()).map { items.getJSONObject(it).getString("Id") }
        }
        assertEquals(listOf(ids.subList(100, 200), ids.subList(200, 250)), windows)
        assertEquals(ids, engine.queueItemIds)
    }

    private fun longList(size: Int) = (0 until size).map { ReceiverItem(id = "e$it", type = "Episode", mediaType = "Video") }

    private fun playLastWindows() = port.sent.map { (_, message) -> JSONObject(message) }
        .filter { it.getString("command") == "PlayLast" }
        .map { message ->
            val items = message.getJSONObject("options").getJSONArray("items")
            (0 until items.length()).map { items.getJSONObject(it).getString("Id") }
        }

    // After an item that failed on the TV, one the receiver never answers shows where it was sent, not where the failed
    // one stopped (the bench, 09/12: an episode sent at 0:00 showed the 1:59 of the one before), nor its duration.
    @Test
    fun anItemSentAfterAFailedOneShowsWhereItWasSent() {
        val engine = playing(119_000)
        media.report(snapshot(playerState = "idle", idleReason = "error", streamDurationMs = 2_400_000), 119_000)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")), startPositionTicks = 300_000_000)) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        assertEquals(30.0, engine.currentPosition, 0.0)
        assertEquals(0.0, engine.duration, 0.0)
        assertEquals(30.0, delegate.positions.last(), 0.0)
    }

    // While the TV still plays the item before, the one sent shows where it was sent until a status of its own.
    @Test
    fun anItemSentWhileAnotherPlaysShowsWhereItWasSent() {
        val engine = playing(119_000)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")), startPositionTicks = 300_000_000)) {}
        media.tick(121_000)
        assertEquals(30.0, engine.currentPosition, 0.0)
    }

    // Past the wait, with still no status of its own, the progress of the item before does not move it either (the
    // bench, 09/12: a send to a session that stopped answering failed showing 5:00, the end of the item before).
    @Test
    fun anItemSentThatTimedOutWhileAnotherPlaysStaysWhereItWasSent() {
        val engine = playing(119_000)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")), startPositionTicks = 300_000_000)) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        media.tick(300_000)
        assertEquals(30.0, engine.currentPosition, 0.0)
        assertEquals(30.0, delegate.positions.last(), 0.0)
    }

    // A send the TV did not take shows where it was sent, under its own title: where the item before plays on is not
    // shown there. The first command acts on that item, so it starts from where the TV really is (review of #2648).

    private val sentAt30 = ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")), startPositionTicks = 300_000_000)

    /** Our item playing at 119 s, a send the channel refused over it, then the TV on at 125 s. */
    private fun playingUnderARefusedSend(vararg overrides: Pair<String, Any?>): CastEngine {
        val engine = playing(119_000, *overrides)
        port.sendError = "down"
        engine.load(SERVER, sentAt30) {}
        port.sendError = null
        media.tick(125_000)
        return engine
    }

    private fun lastStartTicks() = JSONObject(port.sent.last().second).getJSONObject("options").getLong("startPositionTicks")

    @Test
    fun aRefusedSendNeverShowsWhereTheItemBeforePlays() {
        val engine = playingUnderARefusedSend()
        assertEquals(30.0, engine.currentPosition, 0.0)
        assertEquals(0.0, engine.duration, 0.0)
        assertEquals(30.0, delegate.positions.last(), 0.0)
    }

    @Test
    fun aReloadAfterARefusedSendStartsWhereTheTvPlays() {
        val engine = playingUnderARefusedSend()
        engine.reloadCurrentItem(SERVER) {}
        assertEquals(1_250_000_000L, lastStartTicks())
        assertEquals(125.0, engine.currentPosition, 0.0)
        assertEquals(6000.0, engine.duration, 0.0)
    }

    @Test
    fun anAudioChangeAfterASendThatTimedOutHoldsWhereTheTvPlays() {
        val engine = playing(119_000)
        engine.load(SERVER, sentAt30) {}
        media.tick(121_000)
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        media.tick(150_000)
        engine.setAudioTrack(2)
        assertEquals(150.0, engine.currentPosition, 0.0)
    }

    @Test
    fun aSkipOfSecondsAfterARefusedSendStartsWhereTheTvPlays() {
        val engine = playingUnderARefusedSend()
        engine.seekBy(10.0)
        engine.seekBy(9_000.0)
        assertEquals(listOf(135_000L, 6_000_000L), media.seeks)
    }

    @Test
    fun previousAfterARefusedSendGoesBackToTheStartOfWhatTheTvPlays() {
        val engine = playing(119_000)
        port.sendError = "down"
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-2")))) {}
        port.sendError = null
        engine.skipToPrevious()
        assertEquals(listOf(0L), media.seeks)
    }

    @Test
    fun playAfterARefusedSendTakesAStoppedItemWhereItStopped() {
        val engine = playing(119_000)
        media.report(snapshot(playerState = "idle", idleReason = "cancelled"), 0)
        port.sendError = "down"
        engine.load(SERVER, sentAt30) {}
        port.sendError = null
        engine.play()
        assertEquals(1_190_000_000L, lastStartTicks())
    }

    @Test
    fun playAfterARefusedSendTakesAnEndedItemFromItsStart() {
        val engine = playing(119_000)
        media.report(snapshot(playerState = "idle", idleReason = "finished"), 0)
        scheduler.advance(CastEngineConstants.NEXT_ITEM_WAIT_MS)
        port.sendError = "down"
        engine.load(SERVER, sentAt30) {}
        port.sendError = null
        engine.play()
        assertEquals(0L, lastStartTicks())
    }

    // A place asked on the screen meanwhile (a skip button, the bar, a chapter, an intro skipped) is one of the item
    // sent: it moved the item the TV plays there. The start is the one place both have.

    /** Our item playing at 119 s, a send over it the receiver never answered, then the TV on at 125 s. */
    private fun playingUnderASendThatTimedOut(): CastEngine {
        val engine = playing(119_000)
        engine.load(SERVER, sentAt30) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        media.tick(125_000)
        return engine
    }

    private fun assertSeeksOnlyWhatTheTvPlays(engine: CastEngine) {
        engine.seekTo(60.0)
        engine.seekToTracked(60.0, exact = false, requestId = 7)
        assertEquals(emptyList<Long>(), media.seeks)
        assertEquals(listOf(7L to 30.0), delegate.seeksCompleted)
        engine.seekBy(10.0)
        engine.seekTo(0.0)
        assertEquals(listOf(135_000L, 0L), media.seeks)
        media.report(snapshot(), 1_000)
        engine.seekTo(60.0)
        assertEquals(listOf(135_000L, 0L, 60_000L), media.seeks)
    }

    @Test
    fun aPlaceAskedAfterASendThatTimedOutLeavesTheTvWhereItIs() {
        assertSeeksOnlyWhatTheTvPlays(playingUnderASendThatTimedOut())
    }

    @Test
    fun aPlaceAskedAfterARefusedSendLeavesTheTvWhereItIs() {
        assertSeeksOnlyWhatTheTvPlays(playingUnderARefusedSend())
    }

    // An item queued while the first window loads goes after the list, as the receiver plays them.
    @Test
    fun anItemQueuedWhileALongListLoadsGoesAfterTheList() {
        val engine = engine()
        val list = longList(150)
        engine.load(SERVER, ReceiverPlayRequest(items = list)) {}
        engine.enqueue(listOf("x-1"))
        media.report(snapshot(customData = ours("itemId" to "e0", "playSessionId" to "ps-1")), 0)
        assertEquals(listOf(list.drop(100).map { it.id }, listOf("x-1")), playLastWindows())
        assertEquals(list.map { it.id } + "x-1", engine.queueItemIds)
    }

    // A receiver slower than the wait still plays the list: the rest goes once it reports the load's item.
    @Test
    fun aLongListTheReceiverTakesPastTheWaitStillGetsItsRest() {
        val engine = engine()
        val list = longList(150)
        val results = mutableListOf<CastLoadResult>()
        engine.load(SERVER, ReceiverPlayRequest(items = list)) { results += it }
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.TimedOut)), results)
        assertEquals(emptyList<List<String>>(), playLastWindows())
        media.report(snapshot(customData = ours("itemId" to "e0", "playSessionId" to "ps-1")), 0)
        assertEquals(listOf(list.drop(100).map { it.id }), playLastWindows())
        assertEquals(list.map { it.id }, engine.queueItemIds)
    }

    // Another send the channel refuses leaves that list where it was, still waiting for the receiver to take it: its
    // rest and what was queued after it were held for good.
    @Test
    fun aRefusedSendLeavesALateLongListItsRest() {
        val engine = engine()
        val list = longList(150)
        engine.load(SERVER, ReceiverPlayRequest(items = list)) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        engine.enqueue(listOf("x-1"))
        port.sendError = "down"
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        port.sendError = null
        assertEquals(emptyList<List<String>>(), playLastWindows())
        media.report(snapshot(customData = ours("itemId" to "e0", "playSessionId" to "ps-1")), 0)
        val ids = list.map { it.id.orEmpty() }
        assertEquals(listOf(ids.drop(100), listOf("x-1")), playLastWindows())
        assertEquals(ids + "x-1", engine.queueItemIds)
    }

    // The receiver can take the list while that other send is still on its way: the rest goes once it is refused.
    @Test
    fun aLongListTakenUnderASendThenRefusedGetsItsRest() {
        val engine = engine()
        val list = longList(150)
        engine.load(SERVER, ReceiverPlayRequest(items = list)) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        port.holdResults = true
        port.sendError = "down"
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        port.sendError = null
        media.report(snapshot(customData = ours("itemId" to "e0", "playSessionId" to "ps-1")), 0)
        assertEquals(emptyList<List<String>>(), playLastWindows())
        port.holdResults = false
        port.releaseResults()
        val ids = list.map { it.id.orEmpty() }
        assertEquals(listOf(ids.drop(100)), playLastWindows())
        assertEquals(ids, engine.queueItemIds)
    }

    // Taken, the other send replaced that list: its rest goes nowhere, even if the receiver reports it late.
    @Test
    fun aLateLongListReplacedByAnotherSendGetsNoRest() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = longList(150))) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        media.report(snapshot(customData = ours("itemId" to "e0", "playSessionId" to "ps-1")), 0)
        assertEquals(emptyList<List<String>>(), playLastWindows())
        assertEquals(listOf("b-1"), engine.queueItemIds)
    }

    /** A long list the channel took, replaced before the receiver said anything by a send the channel refused. */
    private fun longListUnderARefusedSend(): CastEngine {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = longList(150))) {}
        port.sendError = "down"
        engine.load(SERVER, sentAt30) {}
        port.sendError = null
        return engine
    }

    private fun reportTheLongList() = media.report(snapshot(customData = ours("itemId" to "e0", "playSessionId" to "ps-1")), 0)

    private val longListRest = longList(150).drop(100).map { it.id.orEmpty() }

    // Replaced before it settled, the list lost its rest to a send the channel then refused: the TV played the first
    // window alone (review of #2648). The rest goes once, ahead of what was queued since.
    @Test
    fun aLongListReplacedByARefusedSendGetsItsRest() {
        val engine = longListUnderARefusedSend()
        engine.enqueue(listOf("x-1"))
        assertEquals(emptyList<List<String>>(), playLastWindows())
        reportTheLongList()
        reportTheLongList()
        assertEquals(listOf(longListRest, listOf("x-1")), playLastWindows())
        assertEquals(longList(150).map { it.id } + "x-1", engine.queueItemIds)
    }

    // The receiver can take the list while the send that replaced it is still on its way.
    @Test
    fun aLongListTakenUnderTheSendThatReplacedItGetsItsRestOnceRefused() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = longList(150))) {}
        port.holdResults = true
        port.sendError = "down"
        engine.load(SERVER, sentAt30) {}
        port.sendError = null
        reportTheLongList()
        assertEquals(emptyList<List<String>>(), playLastWindows())
        port.holdResults = false
        port.releaseResults()
        assertEquals(listOf(longListRest), playLastWindows())
        assertEquals(longList(150).map { it.id }, engine.queueItemIds)
    }

    // Taken, the send that replaced it leaves the list no rest, and what is queued since goes on.
    @Test
    fun aLongListReplacedByASendTheTvTookGetsNoRest() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = longList(150))) {}
        engine.load(SERVER, sentAt30) {}
        reportTheLongList()
        engine.enqueue(listOf("x-1"))
        assertEquals(listOf(listOf("x-1")), playLastWindows())
        assertEquals(listOf("item-2", "x-1"), engine.queueItemIds)
    }

    // The receiver refusing the list after that plays none of it: its rest holds nothing any more.
    @Test
    fun aLongListTheReceiverRefusesUnderARefusedSendSendsNoRest() {
        val engine = longListUnderARefusedSend()
        engine.enqueue(listOf("x-1"))
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertEquals(listOf(listOf("x-1")), playLastWindows())
    }

    @Test
    fun aLateLongListTheReceiverRefusesSendsNoRest() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = longList(150))) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        engine.enqueue(listOf("x-1"))
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertEquals(listOf(listOf("x-1")), playLastWindows())
    }

    // Never reported, the list holds what is queued after it, as one that timed out does, until the next send.
    @Test
    fun aLongListNeverReportedUnderARefusedSendHoldsTheQueueUntilTheNextSend() {
        val engine = longListUnderARefusedSend()
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        engine.enqueue(listOf("x-1"))
        assertEquals(emptyList<List<String>>(), playLastWindows())
        engine.load(SERVER, sentAt30) {}
        engine.enqueue(listOf("x-2"))
        assertEquals(listOf(listOf("x-2")), playLastWindows())
    }

    @Test
    fun aLongListUnderARefusedSendLeavesNothingToTheNextSession() {
        val engine = longListUnderARefusedSend()
        engine.stop()
        source.current = FakeSession(sessionId = "session-2", media = media)
        val other = FakeChannelPort(sessionId = "session-2")
        hub.attach(other)
        engine.start(PlayerEngine.Owner.NATIVE_SESSION) {}
        reportTheLongList()
        engine.enqueue(listOf("x-1"))
        assertEquals(emptyList<List<String>>(), playLastWindows())
        assertEquals(listOf("PlayLast"), other.sent.map { JSONObject(it.second).getString("command") })
    }

    // The item before played again alone, for a track or a quality: the receiver's queue is that item, the list sent
    // over it is gone, and its rest held what was queued next until another send.
    @Test
    fun theItemBeforePlayedAgainLeavesALateLongListNoRest() {
        val engine = playing()
        engine.load(SERVER, ReceiverPlayRequest(items = longList(150))) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        engine.reloadCurrentItem()
        engine.enqueue(listOf("x-1"))
        assertEquals(listOf(listOf("x-1")), playLastWindows())
    }

    // The channel can hand that replay's result over after a newer send, itself refused.
    @Test
    fun aReplayTakenUnderARefusedSendLeavesALateLongListNoRest() {
        val engine = playing()
        engine.load(SERVER, ReceiverPlayRequest(items = longList(150))) {}
        scheduler.advance(CastEngineConstants.LOAD_TIMEOUT_MS)
        port.holdResults = true
        engine.reloadCurrentItem()
        port.sendError = "down"
        engine.load(SERVER, sentAt30) {}
        port.sendError = null
        port.holdResults = false
        port.releaseResults()
        engine.enqueue(listOf("x-1"))
        assertEquals(listOf(listOf("x-1")), playLastWindows())
    }

    // A list the receiver refused plays nothing: its rest goes nowhere, and what is queued after it goes on.
    @Test
    fun aLongListTheReceiverRefusesSendsNoRest() {
        val engine = engine()
        val results = mutableListOf<CastLoadResult>()
        engine.load(SERVER, ReceiverPlayRequest(items = longList(150))) { results += it }
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertTrue((results.single() as CastLoadResult.Settled).outcome is ReceiverLoadOutcome.Failed)
        engine.enqueue(listOf("x-1"))
        assertEquals(listOf(listOf("x-1")), playLastWindows())
    }

    @Test
    fun aQueueThatPlaysOnFollowsTheCopyOfAnItemQueuedTwice() {
        val engine = engine()
        val queue = listOf("A", "B", "A", "C").map { ReceiverItem(id = it, type = "Audio") }
        engine.load(SERVER, ReceiverPlayRequest(items = queue)) {}
        media.report(snapshot(customData = ours("itemId" to "A", "playSessionId" to "ps-1")), 0)
        media.report(snapshot(customData = ours("itemId" to "B", "playSessionId" to "ps-2")), 0)
        media.report(snapshot(customData = ours("itemId" to "A", "playSessionId" to "ps-3")), 0)
        engine.reloadCurrentItem()
        assertEquals(2, JSONObject(port.sent.last().second).getJSONObject("options").getInt("startIndex"))
    }

    // A resume joins the receiver app this sender launched, and the SDK then says it did not launch it:
    // the identity turned "not ours" after every resume.
    @Test
    fun aResumeKeepsWhoLaunchedTheReceiverApp() {
        source.current = FakeSession(media = media, wasLaunched = true)
        val engine = engine()
        source.listener!!.onSuspended("session-1")
        source.listener!!.onResumed(FakeSession(media = FakeMedia(), wasLaunched = false))
        assertEquals(true, engine.receiverIdentityIsOurs)
    }

    // Play Services hands a send's result over later: a PlayLast answered after a newer load added its
    // items to the new queue, which a reload then cast again.
    @Test
    fun aPlayLastAnsweredAfterANewLoadStaysOutOfIt() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "t-1")))) {}
        port.holdResults = true
        engine.enqueue(listOf("t-4"))
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        port.holdResults = false
        port.releaseResults()
        media.report(snapshot(customData = ours("itemId" to "b-1", "playSessionId" to "ps-2")), 0)
        engine.reloadCurrentItem()
        val items = JSONObject(port.sent.last().second).getJSONObject("options").getJSONArray("items")
        assertEquals(listOf("b-1"), (0 until items.length()).map { items.getJSONObject(it).getString("Id") })
    }

    // A host that stops the engine and starts it again, a new chrome with a new delegate, never heard the
    // state the receiver was in: the dedupe kept what the old delegate had been told.
    @Test
    fun aStartAfterAStopReportsTheStateToTheNewDelegate() {
        val engine = playing()
        media.report(snapshot(playerState = "paused"))
        engine.stop()
        val next = RecordingDelegate()
        engine.delegate = next
        engine.start(PlayerEngine.Owner.NATIVE_SESSION) {}
        media.report(snapshot(playerState = "paused"))
        assertEquals(listOf(true), next.pauses)
        assertEquals(listOf(false), next.loadings)
    }

    // The hub, still on a session the SDK replaced, announces its ready inside the engine's subscribe:
    // the binding was lost there, yet the engine went on to listen to the media and to start.
    @Test
    fun aBindingLostWhileSubscribingNeitherListensNorStarts() {
        hub.attach(FakeChannelPort(sessionId = "session-2"))
        val lost = mutableListOf<Pair<String?, String?>>()
        CastEngine(SERVER, source, hub, scheduler.schedule, { it() }, logs::add).also {
            it.delegate = delegate
            it.bindingListener = CastBindingListener { sessionId, error -> lost += sessionId to error }
            it.start(PlayerEngine.Owner.NATIVE_SESSION) { started += 1 }
        }
        assertEquals(listOf<Pair<String?, String?>>("session-1" to "The Cast session was replaced"), lost)
        assertEquals(0, started)
        assertNull(media.listener)
    }

    // A reload over one the receiver has not answered: when the newer one failed, the track the older
    // one chose stayed in the getters, though the receiver never played it.
    @Test
    fun aReloadOverAnUnansweredOneUndoesBothWhenItFails() {
        val engine = playing(42_500, hasTextTracks = false)
        engine.setSubtitleTrack(5)
        engine.setAudioTrack(2)
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertEquals(3, engine.getCurrentSubtitleTrack())
        assertEquals(1, engine.getCurrentAudioTrack())
    }

    // A status of the item the TV played before can still come after a load went out: the engine's place
    // in the queue is the load's start until the load settles, or a copy queued twice is lost.
    @Test
    fun aStatusOfThePreviousItemKeepsTheLoadsPlaceInTheQueue() {
        val engine = playing()
        val queue = listOf("A", "B", "A", "C").map { ReceiverItem(id = it, type = "Audio") }
        engine.load(SERVER, ReceiverPlayRequest(items = queue, startIndex = 2)) {}
        media.report(snapshot(), 43_500)
        media.report(snapshot(customData = ours("itemId" to "A", "playSessionId" to "ps-2")), 0)
        engine.reloadCurrentItem()
        assertEquals(2, JSONObject(port.sent.last().second).getJSONObject("options").getInt("startIndex"))
    }

    // A SetVolume the channel did not take reclaimed nothing, and the engine stayed deaf to the bus
    // until its next command: the next status of the play session it left tries again.
    @Test
    fun aBusReclaimTheChannelRefusedIsTriedAgain() {
        engine().loadRecorded()
        media.report(snapshot(), 0)
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        port2.sendError = "receiver busy"
        media.report(snapshot(), 1_000)
        port2.sendError = null
        media.report(snapshot(), 2_000)
        assertEquals(listOf("SetVolume", "SetVolume"), port2.sent.map { JSONObject(it.second).getString("command") })
    }

    // Another sender cast the same item while this engine was away, under its own play session: an item
    // of the queue proved nothing, and the SetVolume gave that playback this engine's server and token.
    @Test
    fun aResumeOntoItsItemUnderAnotherPlaySessionReclaimsNothing() {
        engine().loadRecorded()
        media.report(snapshot(), 0)
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        media.report(snapshot(customData = ours("playSessionId" to "ps-9")), 0)
        assertEquals(emptyList<Pair<String, String>>(), port2.sent)
    }

    // Nor is the TV's last play session: another sender's, seen before the channel came back, got the
    // reclaim and this engine's envelope.
    @Test
    fun aResumeOntoAnotherSendersPlaybackSeenBeforeItReclaimsNothing() {
        engine().loadRecorded()
        media.report(snapshot(), 0)
        media.report(snapshot(customData = ours("itemId" to "item-9", "playSessionId" to "ps-9")), 0)
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        media.report(snapshot(customData = ours("itemId" to "item-9", "playSessionId" to "ps-9")), 1_000)
        assertEquals(emptyList<Pair<String, String>>(), port2.sent)
    }

    // What the receiver went on to through the queue this engine cast is this engine's playback too.
    @Test
    fun aResumeOntoTheItemItsQueueWentOnToReclaimsTheBus() {
        val engine = engine()
        val album = ReceiverPlayRequest(items = listOf("t-1", "t-2").map { ReceiverItem(id = it, type = "Audio") })
        engine.load(SERVER, album) {}
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-1")), 0)
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-1"), playerState = "idle", idleReason = "finished"), 0)
        media.report(snapshot(customData = ours("itemId" to "t-2", "playSessionId" to "ps-2")), 0)
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        media.report(snapshot(customData = ours("itemId" to "t-2", "playSessionId" to "ps-2")), 1_000)
        assertEquals(listOf("SetVolume"), port2.sent.map { JSONObject(it.second).getString("command") })
    }

    @Test
    fun aResumeOntoThePlaySessionItsReloadSettledOnReclaimsTheBus() {
        val engine = engine()
        engine.loadRecorded()
        media.report(snapshot(), 0)
        engine.setAudioTrack(2)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "audioStreamIndex" to 2)), 0)
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "audioStreamIndex" to 2)), 1_000)
        assertEquals(listOf("SetVolume"), port2.sent.map { JSONObject(it.second).getString("command") })
    }

    // A load to another server is under way: the engine's envelope is already that server's, and a reclaim
    // for the playback it left gave the receiver that server and token before the PlayNow went out, or
    // for good when it did not.
    @Test
    fun aLoadOnItsWayHoldsTheBusReclaimBack() {
        val engine = engine()
        engine.loadRecorded()
        media.report(snapshot(), 0)
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        port2.holdResults = true
        engine.load(SERVER.copy(serverAddress = "https://other.example.test", accessToken = "tok-other"), ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        media.report(snapshot(), 1_000)
        assertEquals(listOf("PlayNow"), port2.sent.map { JSONObject(it.second).getString("command") })
    }

    @Test
    fun aResumeOntoThePlaybackItLeftReclaimsTheBus() {
        engine().loadRecorded()
        media.report(snapshot(), 0)
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        media.report(snapshot(), 1_000)
        assertEquals(listOf("SetVolume"), port2.sent.map { JSONObject(it.second).getString("command") })
    }

    // A tracked seek still unanswered when a load went out: its late answer completed the old request at
    // the new item's first status, and the chrome took that item's place for where the seek landed.
    @Test
    fun aTrackedSeekANewLoadSupersedesNeverCompletes() {
        val engine = playing()
        engine.seekToTracked(100.0, exact = true, requestId = 7)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        media.finishSeek(true)
        media.report(snapshot(customData = ours("itemId" to "b-1", "playSessionId" to "ps-2")), 0)
        assertEquals(emptyList<Pair<Long, Double>>(), delegate.seeksCompleted)
    }

    @Test
    fun aTrackedSeekAnsweredBeforeANewLoadIsNotCompletedByIt() {
        val engine = playing()
        engine.seekToTracked(100.0, exact = true, requestId = 7)
        media.finishSeek(true)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        media.report(snapshot(customData = ours("itemId" to "b-1", "playSessionId" to "ps-2")), 0)
        assertEquals(emptyList<Pair<Long, Double>>(), delegate.seeksCompleted)
    }

    // An item queued twice in a row: when the first copy ended the receiver went on to the second, the
    // engine stayed on the first, and a reload played the first copy again from the second's place.
    @Test
    fun theQueueGoingOnToTheNextCopyOfAnItemFollowsIt() {
        val engine = engine()
        val queue = listOf("A", "A", "B").map { ReceiverItem(id = it, type = "Audio") }
        engine.load(SERVER, ReceiverPlayRequest(items = queue)) {}
        media.report(snapshot(customData = ours("itemId" to "A", "playSessionId" to "ps-1")), 0)
        media.report(snapshot(customData = ours("itemId" to "A", "playSessionId" to "ps-1"), playerState = "idle", idleReason = "finished"), 0)
        media.report(snapshot(customData = ours("itemId" to "A", "playSessionId" to "ps-2")), 0)
        engine.reloadCurrentItem()
        assertEquals(1, JSONObject(port.sent.last().second).getJSONObject("options").optInt("startIndex", 0))
    }

    // The windows of a long enqueue went out at once and joined the queue as their results came back,
    // while the receiver queued them in the order sent; a window refused left a gap the next one filled.
    @Test
    fun aLongEnqueueSendsItsNextWindowOnceTheChannelTookTheLast() {
        val engine = engine()
        port.holdResults = true
        engine.enqueue((1..150).map { "t-$it" })
        assertEquals(1, playLasts())
        port.releaseResults()
        assertEquals(2, playLasts())
    }

    @Test
    fun aWindowTheChannelRefusedEndsTheEnqueue() {
        val engine = engine()
        port.sendError = "receiver busy"
        engine.enqueue((1..150).map { "t-$it" })
        assertEquals(1, playLasts())
        assertEquals(listOf("receiver busy"), delegate.errors)
    }

    // A load replaces the receiver's queue: the windows left would join the new one.
    @Test
    fun aLoadBetweenTwoWindowsKeepsTheRestOutOfTheNewQueue() {
        val engine = engine()
        port.holdResults = true
        engine.enqueue((1..150).map { "t-$it" })
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        port.releaseResults()
        assertEquals(1, playLasts())
    }

    private fun playLasts() = port.sent.count { JSONObject(it.second).getString("command") == "PlayLast" }

    // Two loads the channel refused in a row: the second went back to the first one's queue, which the
    // receiver never took, and a reload then dropped the queue the receiver plays.
    @Test
    fun twoRefusedLoadsLeaveTheQueueTheReceiverTook() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf("a-1", "a-2").map { ReceiverItem(id = it) })) {}
        media.report(snapshot(customData = ours("itemId" to "a-1", "playSessionId" to "ps-2")), 0)
        port.holdResults = true
        port.sendError = "down"
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "c-1")))) {}
        port.releaseResults()
        port.holdResults = false
        port.sendError = null
        engine.reloadCurrentItem()
        assertEquals(listOf("a-1", "a-2"), itemsOf(port.sent.last().second))
    }
    // A handler of the superseded load cast again inside the newer load: that load, no longer the one
    // asked, still went out after it, and the receiver played it instead.
    @Test
    fun aLoadSupersededBeforeItsSendNeverGoesOut() {
        val engine = engine()
        var castAgain = true
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "a-1")))) {
            if (castAgain) {
                castAgain = false
                engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "c-1")))) {}
            }
        }
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        assertEquals(listOf("a-1", "c-1"), port.sent.map { itemsOf(it.second).single() })
    }

    private fun itemsOf(text: String): List<String> {
        val items = JSONObject(text).getJSONObject("options").getJSONArray("items")
        return (0 until items.length()).map { items.getJSONObject(it).getString("Id") }
    }

    // A status the media channel cannot read says nothing of the text tracks: the subtitle goes by a
    // reload, as for an item without any, never by a command the receiver would answer with nothing.
    @Test
    fun aSubtitleChangeWithNoStatusToReadReloads() {
        val engine = playing()
        media.status = null
        engine.setSubtitleTrack(3)
        assertEquals(listOf("PlayNow"), commands().map { it.first })
    }

    // An enqueue still sending its windows when the engine let go of the session: the rest went on to
    // the receiver, or to the next one the engine bound to.
    @Test
    fun anEnqueueStopsOnceTheEngineStops() {
        val engine = playing()
        port.holdResults = true
        engine.enqueue((1..150).map { "t-$it" })
        engine.stop()
        port.releaseResults()
        assertEquals(1, playLasts())
    }

    // A replay sends the window that fits one message, which becomes the receiver's whole queue: the
    // items after it go again a window at a time, or the receiver stopped short of them.
    @Test
    fun aReplayOfALongQueueSendsItsTailAgain() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "t-1")))) {}
        engine.enqueue((2..CastEngineConstants.MAX_QUEUE_ITEMS + 1).map { "t-$it" })
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-2")), 0)
        port.sent.clear()
        engine.reloadCurrentItem()
        assertEquals(listOf("PlayNow", "PlayLast"), commands().map { it.first })
        assertEquals(CastEngineConstants.MAX_QUEUE_ITEMS, itemsOf(port.sent[0].second).size)
        assertEquals(listOf("t-${CastEngineConstants.MAX_QUEUE_ITEMS + 1}"), itemsOf(port.sent[1].second))
    }

    // A stopped item played again: the channel refused the PlayNow, and the position went to the 0 the
    // SDK reports for a stopped stream, so the next Play started the item over.
    @Test
    fun aRefusedReplayOfAStoppedItemKeepsItsPosition() {
        val engine = playing(42_500)
        media.report(snapshot(playerState = "idle", idleReason = "cancelled"), 0)
        port.sendError = "down"
        engine.play()
        assertEquals(42.5, engine.currentPosition, 1e-9)
    }

    // A connectionerror with no playbackerror after it, then the playbackerror of another failure: that
    // one is no follow-up and reports.
    @Test
    fun aPlaybackErrorAfterALoneConnectionErrorReports() {
        playing()
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        port.deliver("""{"type":"playbackerror","message":"NotAllowed"}""")
        assertEquals(listOf("playback_info_failed", "playback_failed"), delegate.errors)
    }

    // An end whose status carries no media still ends this engine's playback: the next item of its queue
    // is its own, and a resume onto it reclaims the bus.
    @Test
    fun aResumeOntoTheItemItsQueueWentOnToAfterAnEndWithoutMediaReclaimsTheBus() {
        val engine = engine()
        val album = ReceiverPlayRequest(items = listOf("t-1", "t-2").map { ReceiverItem(id = it, type = "Audio") })
        engine.load(SERVER, album) {}
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-1")), 0)
        media.report(snapshot(playerState = "idle", idleReason = "finished", customData = null, hasMedia = false), 0)
        media.report(snapshot(customData = ours("itemId" to "t-2", "playSessionId" to "ps-2")), 0)
        hub.suspend()
        val port2 = FakeChannelPort()
        hub.attach(port2)
        media.report(snapshot(customData = ours("itemId" to "t-2", "playSessionId" to "ps-2")), 1_000)
        assertEquals(listOf("SetVolume"), port2.sent.map { JSONObject(it.second).getString("command") })
    }

    // A load refused at once over an older one still on its way, then that one refused: the second
    // refusal found no newer load to hand its queue to, and the engine kept a queue the receiver never
    // took, the replay then casting the item alone.
    @Test
    fun twoLoadsRefusedNewestFirstLeaveTheQueueTheReceiverTook() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf("a-1", "a-2").map { ReceiverItem(id = it) })) {}
        media.report(snapshot(customData = ours("itemId" to "a-1", "playSessionId" to "ps-2")), 0)
        port.sendError = "down"
        port.holdResults = true
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        port.holdResults = false
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "c-1")))) {}
        port.releaseResults()
        port.sendError = null
        engine.reloadCurrentItem()
        assertEquals(listOf("a-1", "a-2"), itemsOf(port.sent.last().second))
    }

    // The superseded load's handler cast again inside the newer load, and the channel refused that one
    // at once: the newer load then showed loading for a load that never went out.
    @Test
    fun aLoadCastFromTheSupersededOnesHandlerAndRefusedLeavesNoLoading() {
        val engine = engine()
        var castAgain = true
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "a-1")))) {
            if (castAgain) {
                castAgain = false
                port.sendError = "down"
                engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "c-1")))) {}
            }
        }
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        assertEquals(false, delegate.loadings.last())
    }

    // Two replays of a long queue in a row: the first one's tail went on beside the second one's, and
    // the receiver queued items twice or never got some.
    @Test
    fun aReplayOverTheTailOfAnotherSendsTheWholeQueueOnce() {
        val engine = engine()
        val ids = (1..2 * CastEngineConstants.MAX_QUEUE_ITEMS + 1).map { "t-$it" }
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = ids[0])))) {}
        engine.enqueue(ids.drop(1))
        media.report(snapshot(customData = ours("itemId" to ids[0], "playSessionId" to "ps-2")), 0)
        port.holdResults = true
        engine.reloadCurrentItem()
        port.releaseResults()
        engine.reloadCurrentItem()
        repeat(4) { port.releaseResults() }
        assertEquals(ids, receiverQueue())
    }

    // An item enqueued just before a replay: its PlayLast went out before the PlayNow, which dropped it
    // from the receiver, and the engine dropped it too once the PlayNow was taken.
    @Test
    fun anItemEnqueuedJustBeforeAReplayGoesAgainWithIt() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "t-1")))) {}
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-2")), 0)
        port.holdResults = true
        engine.enqueue(listOf("x-1"))
        engine.reloadCurrentItem()
        repeat(2) { port.releaseResults() }
        port.holdResults = false
        assertEquals(listOf("t-1", "x-1"), receiverQueue())
        engine.reloadCurrentItem()
        assertEquals(listOf("t-1", "x-1"), itemsOf(port.sent.last().second))
    }

    // A replay the channel refused while an enqueue was on its way: the replay had stopped the enqueue,
    // so the window the receiver took stayed out of the engine's queue and the next one never went.
    @Test
    fun anEnqueueOnItsWayGoesOnWhenTheReplayIsRefused() {
        val engine = engine()
        val enqueued = (1..CastEngineConstants.MAX_QUEUE_ITEMS + 1).map { "x-$it" }
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "t-1")))) {}
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-2")), 0)
        port.holdResults = true
        engine.enqueue(enqueued)
        val refused = setOf(port.sent.size)
        port.sendError = "down"
        engine.reloadCurrentItem()
        port.sendError = null
        port.holdResults = false
        port.releaseResults()
        assertEquals(listOf("t-1") + enqueued, receiverQueue(refused))
        engine.reloadCurrentItem()
        assertEquals(listOf("t-1") + enqueued, receiverQueue(refused))
    }

    // A replay the receiver took, then a newer one the channel refused: the first one's tail never went,
    // and the receiver stopped after its window.
    @Test
    fun aTakenReplaySendsItsTailWhenTheNewerOneIsRefused() {
        val engine = engine()
        val ids = (1..2 * CastEngineConstants.MAX_QUEUE_ITEMS + 1).map { "t-$it" }
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = ids[0])))) {}
        engine.enqueue(ids.drop(1))
        media.report(snapshot(customData = ours("itemId" to ids[0], "playSessionId" to "ps-2")), 0)
        port.holdResults = true
        engine.reloadCurrentItem()
        val refused = setOf(port.sent.size)
        port.sendError = "down"
        engine.reloadCurrentItem()
        port.sendError = null
        port.holdResults = false
        port.releaseResults()
        assertEquals(ids, receiverQueue(refused))
    }

    // A window refused on its way while a replay carried it again: the replay sent it, yet the engine
    // reported the refusal.
    @Test
    fun aWindowRefusedUnderATakenReplayReportsNothing() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "t-1")))) {}
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-2")), 0)
        port.holdResults = true
        port.sendError = "down"
        engine.enqueue(listOf("x-1"))
        val refused = setOf(port.sent.size - 1)
        port.sendError = null
        engine.reloadCurrentItem()
        port.holdResults = false
        port.releaseResults()
        assertEquals(listOf("t-1", "x-1"), receiverQueue(refused))
        assertEquals(emptyList<String>(), delegate.errors)
    }

    // A replay's tail and an enqueue asked while that replay was on its way: a later replay sent the enqueue
    // first, in another order than the receiver held them and than iOS sends them.
    @Test
    fun aReplayKeepsATailBeforeAnEnqueueAskedDuringItsReplay() {
        val engine = engine()
        val max = CastEngineConstants.MAX_QUEUE_ITEMS
        val ids = (1..max + 2).map { "t-$it" }
        val enqueued = (1..max + 1).map { "x-$it" }
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = ids[0])))) {}
        engine.enqueue(ids.drop(1))
        media.report(snapshot(customData = ours("itemId" to ids[0], "playSessionId" to "ps-2")), 0)
        port.holdResults = true
        engine.reloadCurrentItem()
        engine.enqueue(enqueued)
        port.releaseResults()
        engine.reloadCurrentItem()
        port.holdResults = false
        port.releaseResults()
        assertEquals(ids + enqueued, receiverQueue())
    }

    // A window refused under a replay the channel refused too, while a Seek by reload had replaced that
    // replay's reload: neither refusal was reported, and the enqueued item was gone.
    @Test
    fun aWindowRefusedUnderARefusedReplayIsReported() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "t-1")))) {}
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-2", "canClientSeek" to false)), 0)
        port.holdResults = true
        port.sendError = "down"
        engine.enqueue(listOf("x-1"))
        engine.reloadCurrentItem()
        port.sendError = null
        engine.seekTo(10.0)
        port.holdResults = false
        port.releaseResults()
        assertEquals(listOf("down"), delegate.errors)
    }

    // A window refused after a load replaced its queue: the enqueue was for the queue the load dropped.
    @Test
    fun aWindowRefusedAfterALoadReportsNothing() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "t-1")))) {}
        port.holdResults = true
        port.sendError = "down"
        engine.enqueue(listOf("x-1"))
        port.sendError = null
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        port.holdResults = false
        port.releaseResults()
        assertEquals(emptyList<String>(), delegate.errors)
    }

    // A playlist of a thousand tracks and more: more than ten windows.
    private val longQueue = 10 * CastEngineConstants.MAX_QUEUE_ITEMS + 1

    // An enqueue on its way when a load the channel refused went out: the receiver kept its queue, yet the load
    // had ended the enqueue, so the window it took stayed out of the engine's queue and the next one never went.
    @Test
    fun anEnqueueOnItsWayGoesOnWhenALoadIsRefused() {
        val engine = playingOne()
        val enqueued = (1..longQueue).map { "x-$it" }
        port.holdResults = true
        engine.enqueue(enqueued)
        val refused = refuseALoad(engine)
        assertEquals(listOf("t-1") + enqueued, receiverQueue(refused))
        engine.reloadCurrentItem()
        assertEquals(listOf("t-1") + enqueued, receiverQueue(refused))
    }

    // The same with a replay's tail: the receiver took the replay, then its first tail window, and the
    // load refused meanwhile had ended the tail, so the second window never went.
    @Test
    fun aReplayTailOnItsWayGoesOnWhenALoadIsRefused() {
        val queued = (1..longQueue).map { "t-$it" }
        val engine = playingOne(queued.drop(1))
        port.holdResults = true
        engine.reloadCurrentItem()
        port.releaseResults()
        val refused = refuseALoad(engine)
        assertEquals(queued, receiverQueue(refused))
        engine.reloadCurrentItem()
        assertEquals(queued, receiverQueue(refused))
    }

    // A window the channel refused under a load it refused too: the enqueue ends on its error, as with no load.
    @Test
    fun aWindowRefusedUnderARefusedLoadReportsItsError() {
        val engine = playingOne()
        val enqueued = (1..longQueue).map { "x-$it" }
        port.holdResults = true
        engine.enqueue(enqueued)
        // Five windows taken, the sixth refused.
        repeat(4) { port.releaseResults() }
        port.sendError = "down"
        port.releaseResults()
        val refusedWindow = port.sent.size - 1
        val refused = refuseALoad(engine) + refusedWindow
        assertEquals(listOf("down"), delegate.errors)
        assertEquals(listOf("t-1") + enqueued.take(5 * CastEngineConstants.MAX_QUEUE_ITEMS), receiverQueue(refused))
    }

    // An item added while a replay was on its way went out before the replay's tail, so the receiver played
    // it after the replayed window instead of at the end.
    @Test
    fun anEnqueueAskedDuringAReplayGoesAfterItsTail() {
        val queued = (1..longQueue).map { "t-$it" }
        val engine = playingOne(queued.drop(1))
        port.holdResults = true
        engine.reloadCurrentItem()
        engine.enqueue(listOf("x-1"))
        port.holdResults = false
        port.releaseResults()
        assertEquals(queued + "x-1", receiverQueue())
        engine.reloadCurrentItem()
        assertEquals(queued + "x-1", receiverQueue())
    }

    // An item added while a long enqueue still had windows to send went out between two of them.
    @Test
    fun anEnqueueAskedDuringALongOneGoesAfterIt() {
        val engine = playingOne()
        val enqueued = (1..longQueue).map { "x-$it" }
        port.holdResults = true
        engine.enqueue(enqueued)
        port.releaseResults()
        engine.enqueue(listOf("y-1"))
        port.holdResults = false
        port.releaseResults()
        assertEquals(listOf("t-1") + enqueued + "y-1", receiverQueue())
        engine.reloadCurrentItem()
        assertEquals(listOf("t-1") + enqueued + "y-1", receiverQueue())
    }

    // A replay on its way when a load the channel refused went out: the receiver took the replay, which
    // carried the enqueues on their way, and those enqueues went on after it, so their items came twice.
    @Test
    fun aLoadRefusedUnderAReplaySendsNothingTwice() {
        val engine = playingOne()
        port.holdResults = true
        engine.enqueue((1..50).map { "x-$it" })
        engine.enqueue((1..CastEngineConstants.MAX_QUEUE_ITEMS).map { "y-$it" })
        engine.reloadCurrentItem()
        val queued = receiverQueue(refuseALoad(engine))
        assertTrue(queued.isNotEmpty())
        assertEquals(queued.distinct(), queued)
    }

    // A replay once the receiver reported a load the channel had not answered yet: it carried the
    // enqueues that load held, items of the queue it replaced.
    @Test
    fun aReplayCarriesNothingOfTheQueueALoadReplaced() {
        val engine = playingOne()
        port.holdResults = true
        engine.enqueue(listOf("x-1"))
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        media.report(snapshot(customData = ours("itemId" to "b-1", "playSessionId" to "ps-3")), 0)
        engine.reloadCurrentItem()
        assertEquals(listOf("b-1"), itemsOf(port.sent.last().second))
    }

    // "t-1" playing, cast with [enqueued] after it.
    private fun playingOne(enqueued: List<String> = emptyList()): CastEngine {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "t-1")))) {}
        if (enqueued.isNotEmpty()) engine.enqueue(enqueued)
        media.report(snapshot(customData = ours("itemId" to "t-1", "playSessionId" to "ps-2")), 0)
        return engine
    }

    // A load the channel refuses, sent while the results are held, then every result handed over: the index
    // of its PlayNow in `port.sent`.
    private fun refuseALoad(engine: CastEngine): Set<Int> {
        val refused = setOf(port.sent.size)
        port.sendError = "down"
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "b-1")))) {}
        port.sendError = null
        port.holdResults = false
        port.releaseResults()
        return refused
    }

    // What the receiver queues: the last PlayNow it took, then each PlayLast after it; [refused] holds
    // the indexes in `port.sent` of the sends the channel refused.
    private fun receiverQueue(refused: Set<Int> = emptySet()): List<String> {
        val taken = port.sent.filterIndexed { index, _ -> index !in refused }
        val last = taken.indexOfLast { JSONObject(it.second).getString("command") == "PlayNow" }
        return taken.drop(last).flatMap { itemsOf(it.second) }
    }

    // A start offset past what ticks hold: the replay position went out clamped to Long.MAX_VALUE, where
    // iOS refuses it.
    @Test
    fun aReplayPositionTicksCannotHoldIsRefused() {
        val engine = playing(1, "canClientSeek" to false, "startPositionTicks" to Long.MAX_VALUE, hasTextTracks = false)
        engine.setSubtitleTrack(5)
        assertTrue(port.sent.isEmpty())
        assertEquals(3, engine.getCurrentSubtitleTrack())
        assertEquals(listOf(CastEngine.POSITION_ERROR), delegate.errors)
    }

    // The phase and the state listener: what the remote screen shows comes from them.

    // Media another sender loaded: the remote screen shows what its Cast metadata says, the reduced player (PR 6).

    @Test
    fun aForeignMediaPublishesItsTitleAndImage() {
        val engine = engine()
        val changes = engine.countStateChanges()
        media.report(snapshot(customData = null, title = "Big Buck Bunny", imageUrl = "https://other.example.test/bbb.jpg"))
        assertTrue(engine.foreign)
        assertEquals("Big Buck Bunny", engine.mediaTitle)
        assertEquals("https://other.example.test/bbb.jpg", engine.mediaImageUrl)
        assertEquals(RemotePhase.PLAYING, engine.phase)
        val before = changes()
        // Another track of the same app: nothing but the metadata changed, and the screen follows it.
        media.report(snapshot(customData = null, title = "Elephants Dream", imageUrl = null))
        assertEquals("Elephants Dream", engine.mediaTitle)
        assertNull(engine.mediaImageUrl)
        assertEquals(before + 1, changes())
        // Gone from the TV: nothing is left of it.
        media.report(snapshot(playerState = "idle", idleReason = "cancelled", customData = null, hasMedia = false))
        assertFalse(engine.foreign)
        assertNull(engine.mediaTitle)
        assertEquals(RemotePhase.NONE, engine.phase)
        scheduler.advance(CastEngineConstants.STOP_HOLD_MS)
        assertTrue("a stop that leaves nothing is a stop", engine.stopRequested)
    }

    // The receiver names its item even when another server sent it: the JS asks the server, and needs the title
    // the TV shows when the server does not know it.
    @Test
    fun aReceiverItemIsNotForeignAndKeepsItsTitle() {
        val engine = engine()
        media.report(snapshot(title = "Episode 2", imageUrl = "https://jellyfin.example.test/Items/item-1/Images/Primary"))
        assertFalse(engine.foreign)
        assertEquals("item-1", engine.currentItemId)
        assertEquals("Episode 2", engine.mediaTitle)
        assertEquals("https://jellyfin.example.test/Items/item-1/Images/Primary", engine.mediaImageUrl)
    }

    // What the TV really plays is the receiver's word: its customData names the method, and a reload's new
    // play session (another cap) another one, which the remote screen hears of.
    @Test
    fun thePlayMethodComesFromTheReceiversCustomData() {
        val engine = playing(42_500, "playSessionId" to "ps-1", "playMethod" to "DirectPlay")
        assertEquals("DirectPlay", engine.playMethod)
        val changes = engine.countStateChanges()
        media.report(snapshot(customData = ours("playSessionId" to "ps-2", "playMethod" to "Transcode")))
        assertEquals("Transcode", engine.playMethod)
        assertEquals(1, changes())
        // Media another sender loaded names none.
        media.report(snapshot(customData = null, title = "Big Buck Bunny"))
        assertNull(engine.playMethod)
    }

    private fun CastEngine.countStateChanges(): () -> Int {
        var changes = 0
        onStateChanged = { changes += 1 }
        return { changes }
    }

    @Test
    fun aStatusChangeTellsTheStateListenerButAPositionTickDoesNot() {
        val engine = engine()
        val changes = engine.countStateChanges()
        media.report(snapshot(), 1_000)
        assertEquals(RemotePhase.PLAYING, engine.phase)
        assertEquals(1, changes())
        media.tick(2_000)
        media.report(snapshot(), 3_000)
        assertEquals(1, changes())
        media.report(snapshot(playerState = "paused"), 3_000)
        assertEquals(RemotePhase.PAUSED, engine.phase)
        assertEquals(2, changes())
        media.report(snapshot(playerState = "paused", customData = ours("subtitleStreamIndex" to 4)), 3_000)
        assertEquals(3, changes())
        media.report(snapshot(playerState = "paused", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 3_000)
        assertEquals(4, changes())
    }

    @Test
    fun theQueueAndItsIndexFollowTheReceiver() {
        val engine = engine()
        engine.load(SERVER, ReceiverPlayRequest(items = listOf("e-1", "e-2").map { ReceiverItem(id = it) })) {}
        val changes = engine.countStateChanges()
        media.report(snapshot(customData = ours("itemId" to "e-1", "playSessionId" to "ps-2")), 0)
        assertEquals(listOf("e-1", "e-2"), engine.queueItemIds)
        assertEquals(0, engine.playingIndex)
        val afterLoad = changes()
        media.report(snapshot(customData = ours("itemId" to "e-2", "playSessionId" to "ps-3")), 0)
        assertEquals(1, engine.playingIndex)
        assertEquals(afterLoad + 1, changes())
    }

    @Test
    fun aFinishedItemIsBetweenUntilTheNextOneLoads() {
        val engine = playing()
        media.report(snapshot(playerState = "idle", idleReason = "finished"))
        assertEquals(RemotePhase.BETWEEN, engine.phase)
        scheduler.advance(5_000)
        media.report(snapshot(playerState = "buffering", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")))
        assertEquals(RemotePhase.LOADING, engine.phase)
        media.report(snapshot(customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")))
        assertEquals(RemotePhase.PLAYING, engine.phase)
    }

    @Test
    fun theEndOfTheQueueIsEndedAfterTheWait() {
        val engine = playing()
        media.report(snapshot(playerState = "idle", idleReason = "finished"))
        val changes = engine.countStateChanges()
        scheduler.advance(CastEngineConstants.NEXT_ITEM_WAIT_MS - 1)
        assertEquals(RemotePhase.BETWEEN, engine.phase)
        scheduler.advance(1)
        assertEquals(RemotePhase.ENDED, engine.phase)
        assertEquals(1, changes())
    }

    @Test
    fun aStopFromTheReceiverIsStoppedAndPlayResumesWhereItWas() {
        val engine = playing(42_500)
        val changes = engine.countStateChanges()
        media.report(snapshot(playerState = "idle", idleReason = "cancelled"), 0)
        scheduler.advance(CastEngineConstants.STOP_HOLD_MS)
        assertEquals(RemotePhase.STOPPED, engine.phase)
        assertTrue(engine.stopRequested)
        assertEquals(2, changes())
        engine.play()
        val options = JSONObject(port.sent.single().second).getJSONObject("options")
        assertEquals(425_000_000L, options.getLong("startPositionTicks"))
        assertEquals(RemotePhase.LOADING, engine.phase)
        assertEquals(3, changes())
    }

    // Two statuses without media in a row (review M13): only the second says a stop was asked, and nothing else the
    // listener hears changes with it. It is heard all the same, or the remote screen never closes as stopped.
    @Test
    fun aStopAfterAnotherStatusWithoutMediaTellsTheStateListener() {
        val engine = playing()
        media.report(snapshot(playerState = "idle", customData = null, hasMedia = false))
        assertFalse(engine.stopRequested)
        val changes = engine.countStateChanges()

        media.report(snapshot(playerState = "idle", idleReason = "cancelled", customData = null, hasMedia = false))
        scheduler.advance(CastEngineConstants.STOP_HOLD_MS)

        assertTrue(engine.stopRequested)
        assertEquals(1, changes())
    }

    // A send of the item the TV holds stopped, refused: the stop the TV still shows is the one from before the send,
    // not one of the send's. The next load takes that back.
    @Test
    fun aRefusedSendLeavesWhatTheTvShowsToBeforeIt() {
        val engine = playing(42_500)
        media.report(snapshot(playerState = "idle", idleReason = "cancelled"), 0)
        assertFalse(engine.afterFailedLoad)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-1")))) {}
        port.deliver("""{"type":"connectionerror","message":"Request failed"}""")
        assertEquals(RemotePhase.STOPPED, engine.phase)
        assertTrue(engine.afterFailedLoad)
        engine.load(SERVER, ReceiverPlayRequest(items = listOf(ReceiverItem(id = "item-1")))) {}
        assertFalse(engine.afterFailedLoad)
    }

    @Test
    fun aSuspendedSessionKeepsTheEngineAndSaysReconnecting() {
        val engine = playing()
        val changes = engine.countStateChanges()
        source.listener!!.onSuspended("session-1")
        assertTrue(engine.reconnecting)
        assertEquals(1, changes())
        assertTrue(source.listener != null)
        assertEquals("item-1", engine.currentItemId)
        assertEquals(RemotePhase.PLAYING, engine.phase)
    }

    @Test
    fun aResumedSessionReadsPositionPauseAndItemAgain() {
        val engine = playing(42_500)
        source.listener!!.onSuspended("session-1")
        val changes = engine.countStateChanges()
        val media2 = FakeMedia()
        source.listener!!.onResumed(FakeSession(media = media2))
        assertFalse(engine.reconnecting)
        assertEquals(1, changes())
        assertEquals(1, media2.statusRequests)
        media2.report(snapshot(playerState = "paused", customData = ours("itemId" to "item-2", "playSessionId" to "ps-2")), 90_000)
        assertEquals("item-2", engine.currentItemId)
        assertEquals(90.0, engine.currentPosition, 1e-9)
        assertTrue(delegate.pauses.last())
        assertEquals(RemotePhase.PAUSED, engine.phase)
    }

    @Test
    fun theCastEngineCannotChangeSpeed() {
        assertFalse(engine().canChangeSpeed)
    }

    @Test
    fun aSeekWithNothingLoadedIsNotSent() {
        val engine = engine()
        assertEquals(RemotePhase.NONE, engine.phase)
        engine.seekTo(10.0)
        engine.seekBy(5.0)
        engine.seekToTracked(20.0, exact = false, requestId = 7)
        assertEquals(emptyList<Long>(), media.seeks)
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
        // The chrome waits for its tracked seek: a refused one answers where the engine is.
        assertEquals(listOf(7L to 0.0), delegate.seeksCompleted)
    }

    @Test
    fun aTrackChangeWithNothingLoadedIsNotSent() {
        val engine = engine()
        engine.setAudioTrack(2)
        engine.setSubtitleTrack(3)
        engine.disableSubtitles()
        assertEquals(emptyList<Pair<String, String>>(), port.sent)
        assertEquals(-1, engine.getCurrentAudioTrack())
        assertEquals(-1, engine.getCurrentSubtitleTrack())
    }
}
