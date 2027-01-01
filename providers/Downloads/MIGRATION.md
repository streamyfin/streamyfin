# Downloads migration guide

What changed under the downloads, for whoever maintains a branch or reads an old issue. How it works
today is in `README.md`.

## Nothing to do for a user

Everything is carried over by itself at the first launch, once somebody is signed in for the
downloads in flight:

| Before | Now | Carried over by |
| --- | --- | --- |
| Finished downloads, one JSON under `downloads.v2.json` | One record and one request each, under `downloads.v3.` | `store/migrateLegacy.ts` |
| Downloads in flight, under `downloads.pending.v1.json` | The same records, and a transfer each | `door/carryPending.ts` |

Both stay as a backup. The first is only read. A title in flight leaves the second when the user
cancels or deletes it, and stays there when it finishes. The whole second list goes at a sign-out,
as it holds their addresses: an earlier version no longer finds them then. A phone too full to save the new entries
keeps the old ones, and tries again later.

The previous database looked like this:

```typescript
interface DownloadsDatabase {
  movies: Record<string, DownloadedItem>;
  series: Record<string, DownloadedSeries>;
  other: Record<string, DownloadedItem>;
}
```

## For the code

`useDownload()` keeps its API: the screens did not change. Underneath:

| Before | Now |
| --- | --- |
| `savePendingDownload`, then `enqueueDownload` in the hook | `requestDownload` |
| `updatePendingDownload` in the listeners | `applyStarted`, `applyRetrying`, `applyLength` |
| `finishDownload`, `finalizePendingDownload` | `applyCompleted`, which goes through `finishTransfer` |
| `deletePendingDownloadFiles` | `deleteRecordFiles` |
| `addDownloadedItem` | `addFinishedRecord`; specs have `test-utils/downloadedItems.ts` |

Do not start a video in native without the door: a transfer with an item id the store does not know
is taken for a cancelled one, and stopped at the next opening. The music downloads have none.

## What behaves differently

- A download native lost, or that failed while the app was closed, is no longer given up without a
  word: the first is asked for again, the second is told
- A failed download keeps the bytes that can still serve, and its subtitles. Asking for it again
  goes on from there
- A title waits for the account that asked for it: at a sign-out it stops, and it goes on once that
  account is back. Removing a server gives up what is not finished there
- A first 401 or 403 is not shown: the title is handed over once more with a new address
- "Delete all" and "delete by type" also remove the failed and paused downloads, which no screen
  lists yet
