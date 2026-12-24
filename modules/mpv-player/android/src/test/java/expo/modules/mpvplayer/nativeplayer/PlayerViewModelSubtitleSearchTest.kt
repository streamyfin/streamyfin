package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

// The subtitle search sheet follows what JS says of a search, as on iOS. The local player closed it only on the
// reload that applies a download, which the remote screen never makes: there it stayed open on "No subtitles found"
// once the subtitle was on the TV (review of #2641).
@RunWith(RobolectricTestRunner::class)
class PlayerViewModelSubtitleSearchTest {
    private fun state(status: String, vararg ids: String) = SubtitleSearchStateRecord().apply {
        this.status = status
        results = ids.map { id -> SubtitleSearchResultRecord().apply { this.id = id } }
    }

    @Test
    fun anAppliedDownloadClosesTheSheetAndTheNextOpenSearchesFresh() {
        val viewModel = PlayerViewModel()
        viewModel.openSubtitleSearch()
        viewModel.updateSubtitleSearch(state("results", "r1", "r2"))
        viewModel.downloadSubtitle("r1")

        viewModel.updateSubtitleSearch(state("applied"))

        assertFalse(viewModel.showSubtitleSearch)
        assertEquals("idle", viewModel.subtitleSearchStatus)
        assertEquals(emptyList<SubtitleSearchResultRecord>(), viewModel.subtitleSearchResults)
        assertNull(viewModel.downloadingResultId)
    }

    // A new search while a download was on its way: the row it marked is not in the new results.
    @Test
    fun anyStateButDownloadingClearsTheRowBeingDownloaded() {
        val viewModel = PlayerViewModel()
        viewModel.openSubtitleSearch()
        viewModel.downloadSubtitle("r1")
        viewModel.updateSubtitleSearch(state("downloading", "r1"))
        assertEquals("r1", viewModel.downloadingResultId)

        viewModel.updateSubtitleSearch(state("results", "r3"))

        assertNull(viewModel.downloadingResultId)
    }
}
