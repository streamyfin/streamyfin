# Background Downloader Module

A native iOS and Android module for downloading large files in the background using `NSURLSession` (iOS) and an OkHttp transfer in a foreground service (Android).

## Features

- **Background Downloads**: Downloads continue even when the app is backgrounded or suspended
- **Progress Tracking**: Real-time progress updates via events
- **Multiple Downloads**: Support for concurrent downloads
- **Cancellation**: Cancel individual or all downloads
- **Pause and resume**: Pause a download and continue it later from the byte it stopped at, where the server allows
- **Custom Destination**: Optionally specify custom file paths
- **Error Handling**: Comprehensive error reporting
- **Cross-Platform**: Works on both iOS and Android

## Usage

### Basic Example

```typescript
import { BackgroundDownloader } from '@/modules';

// Start a download
const taskId = await BackgroundDownloader.startDownload(
  'https://example.com/largefile.mp4'
);

// Listen for progress updates
const progressSub = BackgroundDownloader.addProgressListener((event) => {
  console.log(`Progress: ${Math.floor(event.progress * 100)}%`);
  console.log(`Downloaded: ${event.bytesWritten} / ${event.totalBytes}`);
});

// Listen for completion
const completeSub = BackgroundDownloader.addCompleteListener((event) => {
  console.log('Download complete!');
  console.log('File saved to:', event.filePath);
  console.log('Task ID:', event.taskId);
});

// Listen for errors
const errorSub = BackgroundDownloader.addErrorListener((event) => {
  console.error('Download failed:', event.error);
});

// Cancel a download
BackgroundDownloader.cancelDownload(taskId);

// Get all active downloads
const activeDownloads = await BackgroundDownloader.getActiveDownloads();

// Cleanup listeners when done
progressSub.remove();
completeSub.remove();
errorSub.remove();
```

### Custom Destination Path

```typescript
import { BackgroundDownloader } from '@/modules';
import * as FileSystem from 'expo-file-system';

const destinationPath = `${FileSystem.documentDirectory}myfile.mp4`;
const taskId = await BackgroundDownloader.startDownload(
  'https://example.com/video.mp4',
  destinationPath
);
```

### Pausing a Download

Pause and resume are keyed on `metadata.itemId`, so pass it when starting:

```typescript
import { BackgroundDownloader } from '@/modules';

const metadata = { itemId: 'item-123', title: 'Episode', subtitle: '', labels: {} };
const taskId = await BackgroundDownloader.startDownload(
  'https://example.com/video.mp4',
  destinationPath,
  metadata
);

const result = await BackgroundDownloader.pauseDownload(taskId);
// 'kept'      -> resuming continues from the bytes on disk
// 'discarded' -> stopped, but resume starts again from the first byte
// 'failed'    -> nothing was paused (no transfer with that id, or it had just finished)

await BackgroundDownloader.resumeDownload(
  'item-123',
  'https://example.com/video.mp4',
  destinationPath,
  metadata
);
```

### Pausing a Download

Pause and resume are keyed on `metadata.itemId`, so pass it when starting:

```typescript
import { BackgroundDownloader } from '@/modules';

const metadata = {
  itemId: 'item-123',
  title: 'Episode',
  subtitle: '',
  labels: {},
};

const taskId = await BackgroundDownloader.startDownload(
  'https://example.com/video.mp4',
  destinationPath,
  metadata
);

// 'kept' | 'discarded' | 'failed'
const result = await BackgroundDownloader.pauseDownload(taskId);

// Takes what the download was started with.
await BackgroundDownloader.resumeDownload(
  'item-123',
  'https://example.com/video.mp4',
  destinationPath,
  metadata
);
```

### Managing Multiple Downloads

```typescript
import { BackgroundDownloader } from '@/modules';

const downloads = new Map();

async function startMultipleDownloads(urls: string[]) {
  for (const url of urls) {
    const taskId = await BackgroundDownloader.startDownload(url);
    downloads.set(taskId, { url, progress: 0 });
  }
}

// Track progress for each download
const progressSub = BackgroundDownloader.addProgressListener((event) => {
  const download = downloads.get(event.taskId);
  if (download) {
    download.progress = event.progress;
  }
});

// Cancel all downloads
BackgroundDownloader.cancelAllDownloads();
```

## API Reference

### Methods

#### `startDownload(url: string, destinationPath?: string, metadata?: DownloadActivityMetadata, headers?: Record<string, string>): Promise<number>`

Starts a new background download.

- **Parameters:**
  - `url`: The URL of the file to download
  - `destinationPath`: (Optional) Custom file path for the downloaded file
  - `metadata`: (Optional) Live Activity payload. Its `itemId` is what pause, resume
    and the download events are keyed on: a download started without one cannot be paused
    (`pauseDownload` answers `"failed"` and the transfer continues). See
    [Pausing a Download](#pausing-a-download).
  - `headers`: (Optional) Custom proxy auth headers for a server behind an access gateway.
    They are not persisted, so a download that outlives the process has to be restarted
    from the app.
- **Returns:** Promise that resolves to the task ID (number)

#### `cancelDownload(taskId: number): void`

Cancels a specific download by task ID.

- **Parameters:**
  - `taskId`: The task ID returned by `startDownload`

#### `cancelAllDownloads(): void`

Cancels all active downloads, queued and paused ones included.

#### `pauseDownload(taskId: number): Promise<'kept' | 'discarded' | 'failed'>`

Stops a running download. Requires the download to have been started with `metadata.itemId` —
pausing is keyed on it, and a download started without metadata answers `"failed"` while its
transfer continues. `kept`: its bytes are saved and resuming continues from them.
`discarded`: stopped, but resuming starts from the first byte, which is the case for transcodes
(streamed as the server makes them) and servers without range requests. `failed`: there was no
such transfer, usually because it had just finished.

A paused download holds the queue: nothing queued behind it starts until it is resumed or
cancelled. Pausing is how a user stops all transfers, for instance when leaving Wi-Fi.

#### `resumeDownload(itemId, url, destinationPath?, metadata?, headers?): Promise<number>`

Continues a paused download and resolves with its new task id. Takes what the download was
enqueued with. On Android the pause must be known to native: after a process death call
`restorePausedDownload` first (the app's reconciliation does this), because a resume with no
known pause is rejected there rather than resurrecting a cancelled download. On iOS pauses are
persisted, so no restore is needed.

- **iOS:** the URLSession resume data, kept in Application Support and surviving an app kill.
- **Android:** a `Range` request onto the `.part` file, with `If-Range` set to the first
  response's strong `ETag`. A server that sends no ETag at all (Jellyfin sends only
  `Last-Modified`) gets that date instead, and the resume then also re-reads the bytes just
  before the `.part`'s end from the server and compares them with the file before appending --
  a date cannot tell two versions written in the same second apart, the bytes can. A `200`
  answer starts the file over; a `416` restarts it.

#### `cancelPausedDownload(itemId: string, destinationPath?: string): Promise<void>`

Drops a paused download and the bytes it saved, and lets the queue move on. On Android it also
stops (and waits out) a transfer a racing resume just started for the same item before discarding
the partial.

#### `restorePausedDownload(itemId: string, url: string, destinationPath?: string): void`

Hands native a pause it has forgotten, so the queue is held again. Android keeps pauses in memory,
so after a process death JS reconciliation calls this before it re-enqueues anything. No-op when
native already has the pause.

#### `getActiveDownloads(): Promise<ActiveDownload[]>`

Gets information about all active downloads.

- **Returns:** Promise that resolves to an array of active downloads

### Event Listeners

#### `addProgressListener(listener: (event: DownloadProgressEvent) => void): Subscription`

Listens for download progress updates.

- **Event payload:**
  - `taskId`: number
  - `bytesWritten`: number
  - `totalBytes`: number
  - `progress`: number (0.0 to 1.0)

#### `addCompleteListener(listener: (event: DownloadCompleteEvent) => void): Subscription`

Listens for download completion.

- **Event payload:**
  - `taskId`: number
  - `filePath`: string
  - `url`: string

#### `addErrorListener(listener: (event: DownloadErrorEvent) => void): Subscription`

Listens for download errors.

- **Event payload:**
  - `taskId`: number
  - `error`: string

#### `addPausedListener(listener: (event: DownloadPausedEvent) => void): Subscription`

Native paused a download itself: `reason` says why, and it is in the paused list holding the
queue, as if the user had paused it. `connection` is a lost connection; `stale` (iOS) is saved
resume data that no longer matched after a relaunch, handed back rather than retried without the
download's headers. `kept` says whether the bytes so far were saved; when false, resuming starts
over.

Only downloads enqueued with metadata carrying an `itemId` are paused this way: without one there
is nothing to resume from later, and a lost connection raises `onDownloadError` as before.

- **Android:** a connection failure of a transfer whose bytes can be continued, or of a
  length-less one (a transcode, which restarts on resume). A fixed-length transfer that kept
  nothing raises `onDownloadError`.
- **iOS:** the background session mostly waits out a lost connection. When it gives up with resume
  data and a connection error code, that becomes this pause instead of an error.

#### `addStartedListener(listener: (event: DownloadStartedEvent) => void): Subscription`

Listens for download start confirmation.

- **Event payload:**
  - `taskId`: number
  - `url`: string

## Types

```typescript
interface DownloadProgressEvent {
  taskId: number;
  bytesWritten: number;
  totalBytes: number;
  progress: number;
}

interface DownloadCompleteEvent {
  taskId: number;
  filePath: string;
  url: string;
}

interface DownloadErrorEvent {
  taskId: number;
  error: string;
}

interface DownloadStartedEvent {
  taskId: number;
  url: string;
}

interface ActiveDownload {
  taskId: number; // -1 for queued and paused entries
  url: string;
  itemId?: string;
  destinationPath?: string;
  state?: 'running' | 'queued' | 'paused';
  // For a paused entry: whether a resume continues the saved bytes. False means the shown
  // progress is not what will resume, and it should be reset.
  kept?: boolean;
}
```

## Implementation Details

### iOS Background Downloads

- Uses `NSURLSession` with background configuration
- Session identifier: `com.fredrikburmester.streamyfin.backgrounddownloader`
- Downloads continue when app is backgrounded or suspended
- System may terminate downloads if app is force-quit

### Android Background Downloads

- Streams with OkHttp into a `.part` file inside a `dataSync` foreground service, renamed into
  place when complete
- Shows a download notification while a transfer runs; a paused download releases it
- Queue and pauses live in memory: after a process death JS re-enqueues, and a resume still finds
  the `.part` file
- Requires `INTERNET` permission (automatically added by Expo)

### Background Modes

The app's `Info.plist` already includes the required background mode for iOS:

- `UIBackgroundModes`: `["audio", "fetch"]`

### File Storage

**iOS:** By default, downloaded files are saved to the app's Documents directory.

**Android:** By default, files are saved to the app's external files directory (accessible via `FileSystem.documentDirectory` in Expo).

You can specify a custom path using the `destinationPath` parameter on both platforms.

## Building

After adding this module, rebuild the app:

```bash
# iOS
npx expo prebuild -p ios
npx expo run:ios

# Android
npx expo prebuild -p android
npx expo run:android
```

Or install manually:

```bash
# iOS
cd ios
pod install
cd ..

# Android - prebuild handles everything
npx expo prebuild -p android
```

## Notes

- Background downloads may be cancelled if the user force-quits the app (iOS)
- The OS manages download priority and may pause downloads to save battery
- Android shows a system notification for ongoing downloads
- Downloads over cellular are allowed by default on both platforms
