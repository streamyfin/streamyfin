package expo.modules.exoplayerplayer

import android.os.Looper
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Timeline
import androidx.media3.exoplayer.LoadingInfo
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.trackselection.FixedTrackSelection
import androidx.media3.exoplayer.upstream.DefaultAllocator
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import expo.modules.networksession.UpgradeRedirectDataSource
import java.net.InetAddress
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A server can take longer than the player's read timeout (8 s) to answer after a seek, a disk
 * that has to wake up for example. The retry has to ask for the byte the viewer went to: Media3
 * before 1.12 asked for the one the load before the seek had stopped at (androidx/media #3440).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SlowSeekRetryTest {
    private val server = MockWebServer()
    private val film = wav(FILM_SECONDS)
    private val ranges = CopyOnWriteArrayList<Long>()

    /** How long the server holds the first request past the start of the file. */
    @Volatile private var holdSeconds = 0L

    @Before fun start() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val from = request.getHeader("Range")?.substringAfter("bytes=")?.substringBefore("-")?.toInt() ?: 0
                ranges += from.toLong()
                val response = MockResponse()
                    .setResponseCode(if (from == 0) 200 else 206)
                    .setHeader("Accept-Ranges", "bytes")
                    .setBody(Buffer().write(film, from, film.size - from))
                if (from != 0) {
                    response.setHeader("Content-Range", "bytes $from-${film.size - 1}/${film.size}")
                    if (ranges.size == 2) response.setHeadersDelay(holdSeconds, TimeUnit.SECONDS)
                }
                return response
            }
        }
        server.start(InetAddress.getByName("127.0.0.1"), 0)
    }

    @After fun stop() = server.shutdown()

    @Test fun `asks for the new position again when the server took too long`() {
        holdSeconds = 9

        seekDuringPlayback(SEEK_SECONDS)

        val target = HEADER_BYTES + SEEK_SECONDS * BYTES_PER_SECOND
        assertEquals(listOf(0L, target, target), ranges.toList())
    }

    @Test fun `keeps the request of a server that answers in time`() {
        holdSeconds = 6

        seekDuringPlayback(SEEK_SECONDS)

        assertEquals(listOf(0L, HEADER_BYTES + SEEK_SECONDS * BYTES_PER_SECOND), ranges.toList())
    }

    /** Loads the film's start as the player does, seeks past it and waits for media from there. */
    private fun seekDuringPlayback(seconds: Long) {
        val url = server.url("/Videos/abc/stream").toString()
        val source = ProgressiveMediaSource.Factory(UpgradeRedirectDataSource.Factory(emptyMap(), url))
            .createMediaSource(MediaItem.fromUri(url))
        var timeline: Timeline? = null
        val caller = MediaSource.MediaSourceCaller { _, it -> timeline = it }
        source.prepareSource(caller, PlayerId.UNSET, DefaultBandwidthMeter.Builder(RuntimeEnvironment.getApplication()).build())
        waitFor("the source") { timeline != null }

        val id = MediaSource.MediaPeriodId(checkNotNull(timeline).getUidOfPeriod(0))
        val period = source.createPeriod(id, DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE), 0)
        var prepared = false
        period.prepare(
            object : MediaPeriod.Callback {
                override fun onPrepared(mediaPeriod: MediaPeriod) {
                    prepared = true
                }

                // The player's load control has its buffer: loading only goes on when asked below.
                override fun onContinueLoadingRequested(source: MediaPeriod) = Unit
            },
            0,
        )
        waitFor("the start") { prepared }
        period.selectTracks(
            arrayOf<ExoTrackSelection?>(FixedTrackSelection(period.trackGroups[0], 0)),
            booleanArrayOf(false),
            arrayOfNulls<SampleStream>(1),
            booleanArrayOf(false),
            0,
        )
        val load = { positionUs: Long ->
            period.continueLoading(LoadingInfo.Builder().setPlaybackPositionUs(positionUs).build())
        }
        load(0)
        waitFor("media from the start") { period.bufferedPositionUs > 0 }

        val seekUs = seconds * C.MICROS_PER_SECOND
        assertEquals(seekUs, period.seekToUs(seekUs))
        waitFor("media from the seek") {
            load(seekUs)
            period.bufferedPositionUs > seekUs
        }
        source.releasePeriod(period)
        source.releaseSource(caller)
    }

    private fun waitFor(what: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
        while (!condition()) {
            check(System.nanoTime() < deadline) { "No $what after 20 s, requests from $ranges" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
    }

    private companion object {
        const val HEADER_BYTES = 44L
        const val BYTES_PER_SECOND = 48_000L * 2 * 2
        const val FILM_SECONDS = 60
        const val SEEK_SECONDS = 40L

        /** Silence, 48 kHz 16-bit stereo: a second is always the same number of bytes. */
        fun wav(seconds: Int): ByteArray {
            val data = seconds * BYTES_PER_SECOND.toInt()
            return ByteBuffer.allocate(HEADER_BYTES.toInt() + data).order(ByteOrder.LITTLE_ENDIAN)
                .put("RIFF".toByteArray()).putInt(36 + data).put("WAVEfmt ".toByteArray())
                .putInt(16).putShort(1).putShort(2).putInt(48_000).putInt(BYTES_PER_SECOND.toInt())
                .putShort(4).putShort(16).put("data".toByteArray()).putInt(data)
                .array()
        }
    }
}
