# Downloads Module

This module handles all download functionality for the Streamyfin app, including video downloads, subtitles, trickplay images, and cover images.

## Architecture

The store says what is wanted and what is over, native says where each transfer is, and the door
is the only code that talks to both. The hooks show what the door answers and tell the user.

- **`door/`** - The one way in. `door.ts` asks for a title, cancels, removes, pauses, resumes and
  tries again. `nativeEvents.ts` reads what native reports, `reconcile.ts` compares the store with
  native, `openings.ts` does so at launch, at each return to the front and at each sign-in.
  `account.ts` stops the downloads of an account that leaves, and those of a removed server.
  `processes.ts` turns the records into the cards on screen. `transferStore.ts` keeps the address
  of each transfer, which holds the user's token, until the title is over
- **`engine/`** - The rules, without side effects: what a failure calls for (`retryPolicy.ts`) and
  what each event makes of a record (`transitions.ts`)
- **`store/`** - What was asked for (requests) and what is on the disk (records), one MMKV key
  each. `migrateLegacy.ts` carries the downloads of the previous single JSON over, once

### Core Files

- **`database.ts`** - The finished downloads, as the screens and the players read them, served
  from `store/`
- **`pendingDownloads.ts`** - The downloads in flight of the versions before the store. Read only,
  for `door/carryPending.ts` to carry them over
- **`fileOperations.ts`** - Deletes the files of a download and leaves those another one uses
- **`additionalDownloads.ts`** - Trickplay sheets, subtitles, cover images and segments
- **`downloadErrors.ts`**, **`failureNotice.ts`**, **`notifications.ts`** - Why a download failed,
  and how the user is told
- **`cancelledTransfers.ts`** - The native tasks cancelled in this session, whose events can still
  arrive
- **`liveActivity.ts`** - What native shows of a download: the iOS Live Activity, the Android
  notification
- **`downloadHeaders.ts`**, **`downloadRequest.ts`** - Headers and address of a video
- **`utils.ts`**, **`types.ts`** - File names, URI conversion, types

### Hooks

- **`useDownloadOperations.ts`** - Start, cancel and delete, with their toasts
- **`useDownloadEventHandlers.ts`** - Hears native, updates the cards and notifies
- **`useDownloadReconciliation.ts`** - Puts the cards back at each opening and tells what ended
  meanwhile
- **`useDownloadedItems.ts`**, **`useDownloadSpeedCalculator.ts`**, **`useDownloadStalled.ts`** -
  The list, and the speed, remaining time and stall of a card

### Main Provider

- **`DownloadProvider.tsx`** - React context provider that orchestrates all download functionality

## Features

### Video Downloads
- Background download support using native module
- Progress tracking and reporting
- A queue that outlives the app: native goes on without it, and the store is compared with native
  at the next opening
- New tries by themselves when the connection breaks or the server is out of reach
- Pause, resume and try again are in the door, but no screen offers them yet

### Additional Assets (Automatic)
Before native gets the video, the following are downloaded:

1. **Trickplay Images** - Preview thumbnail sheets for video scrubbing
2. **Subtitles** - The server's text subtitle files: those kept next to the source, and, for a transcoded download, the ones the transcode cannot hold. An original file keeps its embedded subtitles inside it
3. **Cover Images** - Primary item images and series images
4. **Segments** - Intro and credit skip timestamps

### File Management
- Automatic cleanup of all associated files (video, subtitles, trickplay)
- Size calculation including all assets
- Batch delete operations

## Implementation Details

### Storage
- **MMKV** - Requests, records and transfers, one key each
- **expo-file-system** - Used for file operations
- **Native module** - Used for background downloads

## Usage

```typescript
import { useDownload } from '@/providers/DownloadProvider';

function MyComponent() {
  const {
    startBackgroundDownload,
    cancelDownload,
    deleteFile,
    getDownloadedItems,
    processes,
  } = useDownload();

  // Start a download
  await startBackgroundDownload(url, item, mediaSource, bitrate);

  // Cancel a download
  await cancelDownload(itemId);

  // Delete a download
  await deleteFile(itemId);

  // Get all downloads
  const items = getDownloadedItems();
}
```

## Event Flow

1. **Asked for** (`requestDownload`)
   - The files that go with the video are written: subtitles, trickplay sheets, images
   - The request, the transfer and the record are saved, the record last
   - The card shows, then native gets the title

2. **On its way**
   - Native says it started, progresses, or tries again by itself: the record and the card follow
   - A cut costs a conversion its new try, unless the network goes within 10 seconds of it
   - A first refusal (401, 403) hands the title over once more, with a new address

3. **Over**
   - Whole: the record is done, the title is in the list, the user is notified
   - A conversion cut short: its file goes, and the title is handed over once more by itself, as
     another conversion. It has one new try in all, one that native made for a cut included
   - Cut short again, or given up by native: the record stays as failed, with the bytes that can
     still serve, and the user is told why. Asking for the title again goes on from there

4. **Cancelled or deleted**
   - The transfer is stopped, then the files, the address and the record go
   - A file another download uses stays

5. **Its account leaves**: signed out, refused by the server, or replaced by another
   - Every title leaves native and stays in line, without its address, its token or the proxy's
     headers. On iOS the bytes go too, as they are kept with the whole request
   - A link with the token of another account is never used: a new address is asked for first
   - Back on the same account, each gets a new address and goes on. Another account does not see
     them, but for one line on the downloads page that counts them and can delete them. Asking for
     one of them makes it a title of that account
   - A server removed from the list gives up what is not finished there
   - Finished titles stay, for every account

## Known limits

- A new try native makes for a cut while the app is closed is not known to the record. When that
  conversion then ends short, it gets one more
- A cut stays counted when the app is not told in time that the network went, as when iOS has it
  suspended. That conversion has no new try left if it is handed over again, or ends short
- When the server stops in the middle of a conversion, the title can stay in line without a message:
  its new try needs an address the server is not there to give. It starts again when the app is
  opened or comes back to the front
- No screen lists a failed or paused download. "Delete all" and "delete by type" take them along
- A card shows a title that waits for the network, the server or room on the device as in line
- Failed titles are not in the count of the titles that wait for another account
- Nothing of one server is sent to another (`door/otherServer.test.ts`)
- On iOS the queue does not follow the network, so a cut that iOS reports to the app costs a try
  even when the network then goes. In the iPhone runs with the network off for a minute, iOS retried
  by itself and no error of the app was seen, but its log did not cover the whole runs. An error
  told to the app and followed by a lost network within 10 seconds has never been observed

## Tests

The specs run on the doubles of `test-utils/`: `backgroundDownloader.ts` (the native module),
`downloadDoor.ts` (a title in the store in a given state), `downloadsOnTheirWay.ts` (the same for
the hooks), `mmkv.ts` and `fileSystem.ts`.
