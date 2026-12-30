package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.*
import org.junit.Test

class PendingSeekReportTest {
    @Test fun finalCompletionPersistsAfterTheOldNearbyPauseTick() {
        val report = PendingSeekReport()
        val previousRequest = report.request(4.333)
        val currentRequest = report.request(4.446)
        var trackedPosition = 4.333
        var persistedPosition = trackedPosition
        // A nearby pause snapshot is still ordinary progress. It has no
        // current decoder completion token and cannot consume this request.
        assertFalse(report.acceptCompletion(previousRequest, trackedPosition))
        trackedPosition = 4.445
        if (report.acceptCompletion(currentRequest, trackedPosition)) persistedPosition = trackedPosition
        assertEquals(4.445, persistedPosition, 0.000001)
    }

    @Test fun supersededSeekWaitsForTheNewLandingPosition() {
        val report = PendingSeekReport()
        val old = report.request(10.0)
        val current = report.request(10.2)
        assertFalse(report.acceptCompletion(old, 10.19))
        assertTrue(report.acceptCompletion(current, 10.208333))
    }

    @Test fun decoderReloadDiscardsOldSeekAcknowledgement() {
        val report = PendingSeekReport()
        val old = report.request(28.8)
        report.reset()
        val current = report.request(28.8)
        assertFalse(report.acceptCompletion(old, 28.8))
        assertTrue(report.acceptCompletion(current, 28.8))
    }

    @Test fun coalescedRestartsAlwaysPersistTheLatestPhysicalCompletion() {
        val report = PendingSeekReport()
        val current = report.request(4.446)
        assertTrue(report.acceptCompletion(current, 4.333))
        assertTrue(report.acceptCompletion(current, 4.445))
    }

    @Test fun soloKeyframeLandingUsesTheDecoderClockRatherThanTheRequestedTarget() {
        val report = PendingSeekReport()
        val current = report.request(10.8)
        assertTrue(report.acceptCompletion(current, 5.0))
        assertFalse(report.acceptCompletion(current, Double.NaN))
    }

    // Until then the picture is where the playback was, and the position already where it goes.
    @Test fun aSeekIsPendingUntilItsOwnLanding() {
        val report = PendingSeekReport()
        assertFalse(report.isPending)
        val old = report.request(10.0)
        val current = report.request(20.0)
        report.acceptCompletion(old, 10.0)
        assertTrue(report.isPending)
        report.acceptCompletion(current, 20.0)
        assertFalse(report.isPending)
        report.request(30.0)
        report.reset()
        assertFalse("a reload drops the seek", report.isPending)
        val last = report.request(40.0)
        report.settle()
        assertFalse("an engine that loaded anew reports no landing", report.isPending)
        assertTrue("one that lands all the same still counts", report.acceptCompletion(last, 40.0))
    }
}
