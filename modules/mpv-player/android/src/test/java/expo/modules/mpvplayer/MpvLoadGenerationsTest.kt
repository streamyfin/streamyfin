package expo.modules.mpvplayer

import org.junit.Assert.*
import org.junit.Test

class MpvLoadGenerationsTest {
    // A load as load() makes it: a generation, then the playlist entry loadfile created.
    private fun MpvLoadGenerations.load(entryId: Long): Long = opened().also { queue(it, entryId) }

    /** A load on its way into mpv, before loadfile made its entry. */
    private fun MpvLoadGenerations.opened(): Long = begin().also(::open)

    private fun playing(entryId: Long = 1): Pair<MpvLoadGenerations, Long> {
        val generations = MpvLoadGenerations()
        val generation = generations.load(entryId)
        generations.onStartFile(entryId)
        return generations to generation
    }

    @Test fun replacedFileValuesAreNotCurrentUntilTheNewFileStarts() {
        val (generations, first) = playing()
        assertEquals(first, generations.current)

        val second = generations.load(entryId = 2)
        assertNull(generations.current)
        generations.onStartFile(2)
        assertEquals(second, generations.current)
    }

    @Test fun valueReadBeforeALoadIsNotWrittenAfterIt() {
        val (generations, _) = playing()
        generations.begin()
        // load() seeded the cache with the new file's start position.
        var cachedPosition = 0.0
        val written = generations.ifCurrent { cachedPosition = 562.7 }
        assertNull(written)
        assertEquals(0.0, cachedPosition, 0.0)
    }

    @Test fun reportTakenBeforeALoadIsStaleOnDelivery() {
        val (generations, _) = playing()
        val stamped = generations.ifCurrent {}!!
        assertTrue(generations.isLatest(stamped))
        generations.begin()
        assertFalse(generations.isLatest(stamped))
    }

    @Test fun loadReplacedBeforeItsFileStartedDoesNotHoldTheNextOneBack() {
        val (generations, _) = playing()
        generations.load(entryId = 2)
        val third = generations.load(entryId = 3)
        // mpv dropped entry 2 for entry 3 before starting it: only 3 starts.
        generations.onStartFile(3)
        assertEquals(third, generations.current)

        val fourth = generations.load(entryId = 4)
        generations.onStartFile(4)
        assertEquals(fourth, generations.current)
    }

    @Test fun olderFileStartingWhileANewerLoadWaitsIsNotCurrent() {
        val (generations, _) = playing()
        generations.load(entryId = 2)
        val third = generations.load(entryId = 3)
        generations.onStartFile(2)
        assertNull(generations.current)
        generations.onStartFile(3)
        assertEquals(third, generations.current)
    }

    @Test fun startThatBeatsTheLoadToItsEntryStillCounts() {
        val (generations, _) = playing()
        val second = generations.opened()
        // The event thread saw mpv start entry 2 before load() recorded it.
        generations.onStartFile(2)
        generations.queue(second, 2)
        assertEquals(second, generations.current)
    }

    // Entry 2 is still waiting, replaced before mpv got to it, when entry 3 starts ahead of
    // its queue(): the start was dropped, so positions stayed held back for the whole file
    // and its drop was never reported, also when the idle came before queue().
    @Test fun startThatBeatsTheLoadToItsEntryCountsWithAnOlderLoadStillWaiting() {
        for (idleBeforeQueue in listOf(false, true)) {
            val (generations, _) = playing()
            generations.load(entryId = 2)
            val third = generations.opened()
            generations.onStartFile(3)
            // mpv sends one idle for the drop: it reports it, or nothing does.
            val earlyIdle = if (idleBeforeQueue) generations.onIdle() else null
            generations.queue(third, 3)
            val reported = if (idleBeforeQueue) earlyIdle else generations.onIdle()
            assertEquals("idle before queue $idleBeforeQueue", third, generations.current)
            assertEquals("idle before queue $idleBeforeQueue", third, reported)
        }
    }

    @Test fun startOfAFileNoLongerInThePlaylistChangesNothing() {
        val (generations, first) = playing()
        generations.onStartFile(null)
        assertEquals(first, generations.current)
    }

    @Test fun loadWithoutAnEntryIdStillBecomesCurrentAtTheNextStart() {
        val (generations, _) = playing()
        val second = generations.opened()
        // The entry id read after loadfile failed.
        generations.queue(second, null)
        assertNull(generations.current)
        assertTrue(generations.onStartFile(7))
        assertEquals(second, generations.current)
    }

    @Test fun startNamingAKnownLoadWinsOverOneWithoutAnEntryId() {
        val (generations, _) = playing()
        generations.queue(generations.begin(), null)
        val third = generations.load(entryId = 3)
        assertTrue(generations.onStartFile(3))
        assertEquals(third, generations.current)
    }

    @Test fun startNamingNoPendingLoadChangesNothingAndSaysSo() {
        val (generations, first) = playing()
        assertFalse(generations.onStartFile(42))
        assertEquals(first, generations.current)
    }

    @Test fun nothingIsCurrentAfterTeardownUntilTheNextLoadStarts() {
        val (generations, _) = playing()
        generations.reset()
        assertNull(generations.current)
        val next = generations.load(entryId = 2)
        assertNull(generations.current)
        generations.onStartFile(2)
        assertEquals(next, generations.current)
    }

    // A load that failed (401, 404, server gone) left a spinner with no error: libmpv 1.0
    // passes no END_FILE reason, and mpv going idle is the only sign it gave the file up.
    @Test fun idleAfterTheLatestFileStartedMeansMpvDroppedIt() {
        val (generations, first) = playing()
        assertEquals(first, generations.onIdle())
        // One drop, one report.
        assertNull(generations.onIdle())
    }

    @Test fun idleOfTheStopBeforeALoadIsNotADrop() {
        val (generations, _) = playing()
        val second = generations.load(entryId = 2)
        // load() stops the old file first: its idle comes before the new file starts.
        assertNull(generations.onIdle())
        generations.onStartFile(2)
        assertEquals(second, generations.onIdle())
    }

    // A 401 answered in a few ms: by the time the event thread reads the playlist at
    // START_FILE, mpv has already dropped the file and nothing is marked playing.
    @Test fun aStartReadAfterMpvDroppedTheFileStillCountsForTheLatestLoad() {
        val (generations, _) = playing()
        val second = generations.load(entryId = 2)
        generations.onStartFile(null)
        assertEquals(second, generations.onIdle())
    }

    // The unreadable start then belongs to the file a newer load replaced: never a drop of that load.
    @Test fun aStartReadAfterANewerLoadTookItsPlaceIsNotADrop() {
        val (generations, _) = playing()
        generations.load(entryId = 2)
        generations.begin()
        generations.onStartFile(null)
        assertNull(generations.onIdle())

        generations.load(entryId = 4)
        generations.onStartFile(null)
        assertNull(generations.onIdle())
    }

    // A main thread held up between loadfile and queue() (an old tablet under load) lets a
    // 401 beat it: the start, and the idle too, come before the load recorded its entry.
    @Test fun aFileDroppedBeforeItsLoadQueuedIsStillReported() {
        // The start read nothing (mpv had dropped the file already) or the file's entry.
        for (startRead in listOf<Long?>(null, 2)) {
            val (generations, _) = playing()
            val second = generations.opened()
            generations.onStartFile(startRead)
            assertEquals("start read $startRead", second, generations.onIdle())
            generations.queue(second, 2)

            // Nothing of it was left waiting: the next load's dropped file is reported too.
            val third = generations.load(entryId = 3)
            generations.onStartFile(null)
            assertEquals("start read $startRead", third, generations.onIdle())
        }
    }

    @Test fun idleBeforeAnyLoadOrAfterTeardownIsNotADrop() {
        assertNull(MpvLoadGenerations().onIdle())
        val (generations, _) = playing()
        generations.reset()
        assertNull(generations.onIdle())

        // A load torn down before it queued: a late start is not its drop.
        generations.begin()
        generations.reset()
        generations.onStartFile(null)
        assertNull(generations.onIdle())
    }

    // Next pressed twice: the second load is asked for while mpv still opens the first one's file.
    @Test fun aStartOfTheLoadBeingOpenedDoesNotCountForANewerOne() {
        val generations = MpvLoadGenerations()
        val first = generations.opened()
        val second = generations.begin()
        generations.onStartFile(1)
        generations.queue(first, 1)
        assertNull(generations.current)

        generations.open(second)
        generations.queue(second, 2)
        generations.onStartFile(2)
        assertEquals(second, generations.current)
    }

    // The next mpv numbers its entries from 1 again: a leftover entry 1 would take its start.
    @Test fun aLoadStillOpeningAtTheTeardownLeavesNothingForTheNextMpv() {
        val generations = MpvLoadGenerations()
        val old = generations.opened()
        generations.reset()
        generations.queue(old, 1)
        val next = generations.load(entryId = 1)
        generations.onStartFile(1)
        assertEquals(next, generations.current)
    }
}
