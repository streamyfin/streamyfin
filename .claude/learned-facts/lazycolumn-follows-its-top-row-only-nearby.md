# A LazyColumn Finds Its Top Row Again by Key Only Some Hundred Rows Around

**Date**: 2026-12-22
**Category**: native-modules
**Key files**: `modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/nativeplayer/ui/remote/PlayerListPanel.kt`, `modules/mpv-player/android/src/test/java/expo/modules/mpvplayer/nativeplayer/ui/remote/PlayerListPanelTest.kt`

## Detail

The queue panel holds a window of the queue and asks JS for another one when a row near its edge shows. The new window shifts every row by about 160 places. Stable keys are supposed to keep the list where it is, but Compose (read in foundation 1.12.1) looks for the key of the top row only about a hundred places around its old index. Past that it keeps the index, which now holds other tracks, near the edge again, so the panel asks again: one fling ran from track 2313 to 4957 in 15 requests.

Two things are needed, and one alone is not enough:

- When the start of the window changes, `keepPlace` puts the top row back with `requestScrollToItem`. This stops a fling in progress; a finger that is down goes on.
- The request for more rows comes from the rows on screen (`layoutInfo.visibleItemsInfo`), not from the rows composed. The list composes the next ones ahead by index, and after a new window that index is another row, which asked in turn.

Windows small enough to stay under a hundred places are not a way out: the shift depends on the row that asks, and a late answer or a row held and then dropped goes over it.
