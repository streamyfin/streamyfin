package expo.modules.exoplayerplayer

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Timeline
import androidx.media3.common.TrackGroup
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.exoplayer.RendererCapabilities
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** Which subtitle file Media3's own selector plays, for the files the player gives it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SidecarSubtitleTest {
    private val english = sidecarSubtitle("https://server/Subtitles/2/Stream.srt")!!
    private val french = sidecarSubtitle("https://server/Subtitles/3/Stream.srt?ApiKey=key")!!

    // A burned-in ASS or PGS is in the picture, and JS then leaves the text tracks alone: the
    // first file next to it was drawn over it.
    @Test
    fun playsNoFileTheStreamLoadedWithOnItsOwn() {
        assertNull(played(listOf(english, french)))
    }

    @Test
    fun playsTheFileThatIsSelected() {
        assertEquals(french.id, played(listOf(english, french), selected = french))
    }

    @Test
    fun playsAFileAddedToBeShownOverTheOnesTheStreamLoadedWith() {
        val added = sidecarSubtitle("file:///subtitles/added.srt", select = true)!!
        assertEquals(added.id, played(listOf(english, french).withAdded(added)))
    }

    @Test
    fun playsTheLastOfTwoFilesAddedToBeShown() {
        val first = sidecarSubtitle("file:///subtitles/first.srt", select = true)!!
        val second = sidecarSubtitle("file:///subtitles/second.srt", select = true)!!
        assertEquals(second.id, played(listOf(english).withAdded(first).withAdded(second)))
    }

    @Test
    fun keepsTheFileOnScreenWhenAnotherIsOnlyMadeAvailable() {
        val shown = sidecarSubtitle("file:///subtitles/shown.srt", select = true)!!
        val saved = sidecarSubtitle("file:///subtitles/saved.srt")!!
        assertEquals(shown.id, played(listOf(english).withAdded(shown).withAdded(saved)))
    }

    @Test
    fun leavesOutAFormatMedia3DoesNotRead() {
        assertNull(sidecarSubtitle("https://server/Subtitles/4/Stream.sup"))
    }

    private fun played(
        files: List<MediaItem.SubtitleConfiguration>,
        selected: MediaItem.SubtitleConfiguration? = null,
    ): String? {
        val context = RuntimeEnvironment.getApplication()
        val groups = files.associateWith { file ->
            TrackGroup(
                Format.Builder()
                    .setId(file.id)
                    .setSampleMimeType(file.mimeType)
                    .setSelectionFlags(file.selectionFlags)
                    .build(),
            )
        }
        val selector = DefaultTrackSelector(context)
        selector.init({}, DefaultBandwidthMeter.getSingletonInstance(context))
        val parameters = selector.buildUponParameters()
            .apply { selected?.let { setOverrideForType(TrackSelectionOverride(groups.getValue(it), 0)) } }
            .build()
        selector.setParameters(parameters)
        // The player hands them over on its playback thread; without it the selector keeps the old ones.
        selector.onParametersActivated(parameters)
        val result = selector.selectTracks(
            arrayOf(textRenderer),
            TrackGroupArray(*groups.values.toTypedArray()),
            MediaSource.MediaPeriodId(Any()),
            Timeline.EMPTY,
        )
        return result.selections[0]?.selectedFormat?.id
    }

    private val textRenderer = object : RendererCapabilities {
        override fun getName() = "text"

        override fun getTrackType() = C.TRACK_TYPE_TEXT

        override fun supportsFormat(format: Format) = RendererCapabilities.create(
            if (MimeTypes.isText(format.sampleMimeType)) C.FORMAT_HANDLED else C.FORMAT_UNSUPPORTED_TYPE,
        )

        override fun supportsMixedMimeTypeAdaptation() = RendererCapabilities.ADAPTIVE_NOT_SUPPORTED
    }
}
