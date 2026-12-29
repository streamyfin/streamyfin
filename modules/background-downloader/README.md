# Background Downloader Module

A native iOS and Android module for downloading large files in the background using `NSURLSession` (iOS) and OkHttp in a user-initiated data transfer job or, before Android 14, a foreground service (Android).

## Features

- **Background Downloads**: Downloads continue even when the app is backgrounded or suspended
- **Progress Tracking**: Real-time progress updates via events
- **Multiple Downloads**: Support for concurrent downloads
- **Cancellation**: Cancel individual or all downloads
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

#### `startDownload(url: string, destinationPath?: string): Promise<number>`

Starts a new background download.

- **Parameters:**
  - `url`: The URL of the file to download
  - `destinationPath`: (Optional) Custom file path for the downloaded file
- **Returns:** Promise that resolves to the task ID (number)

#### `cancelDownload(taskId: number): void`

Cancels a specific download by task ID.

- **Parameters:**
  - `taskId`: The task ID returned by `startDownload`

#### `cancelAllDownloads(): void`

Cancels all active downloads.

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
  taskId: number;
  url: string;
  state: 'running' | 'suspended' | 'canceling' | 'completed' | 'unknown';
}
```

## Implementation Details

### iOS Background Downloads

- Uses `NSURLSession` with background configuration
- Session identifier: `com.fredrikburmester.streamyfin.backgrounddownloader`
- Downloads continue when app is backgrounded or suspended, and iOS relaunches the app when one ends
- The queue (`DownloadQueue.swift`) runs one title at a time and is saved after every change. A title
  is known by its `destinationPath`, and each try carries a name of its own: an event of a try that
  was replaced or cancelled is ignored
- A download enqueued with `managedDownload(...)` starts again by itself after a cut, a server out of
  reach, a full disk, or a force-quit, which makes iOS cancel its transfers. Without options, the
  first failure is final and a force-quit forgets the download
- An original resumes from the byte it stopped at when iOS gives the data for it. That data holds
  the whole request, so it is kept encrypted (`ResumeDataStore.swift`), and never used after seven
  days. It is only used for the same address, headers and networks; giving up a download that is
  paused, or that failed for good with `keptBytes` above 0, needs
  `forgetPausedDownload(destinationPath)`, since no queue holds it any more
- Custom proxy headers are never written with the queue: after a relaunch such a title waits, as
  `queued`, for the app to enqueue it again with them. `Authorization` is made again from the address
- The Live Activity says what a title waits for: its turn, the server or room on the device. While a
  title waits its bar stays where it is, and the activity stays open as long as a title is still to
  come. iOS does not say that it holds a transfer back, so a title is `queued` until its first byte
  (`DownloadEntry.activityState`). Nor does it say that the server went away in the middle of a
  transfer: after `stallAfterMs` without a byte the title is `stalled`, only while the app is in the
  foreground, as iOS stops reporting progress soon after the phone is locked. In the background, phone
  locked or not, the bar follows its estimate, then goes back to the last measure, and a title that
  was `stalled` turns grey after a while: its data may have come back
- The pure files have checks that run on a Mac without a simulator: `scripts/ios/test-download-*.sh`,
  `test-transfer-failure.sh`, `test-resume-data-store.sh` and `test-serial-tasks.sh`

### Android Background Downloads

- `DownloadRuntime.kt` holds the downloads of the process. What keeps the process alive and shows the
  notification starts with the first download and stops when none can get further without the app
  (`ServiceKeeper.kt`):
  - Android 14 and later: `DownloadJobService.kt`, one user-initiated data transfer job for the whole
    queue. Transfers wait for Android to start the job. The system runs it only while there is a
    network, starts it again after it stopped it, and keeps it over a reboot. Android may refuse to
    schedule it while the app is in the background: the title then waits until the app is opened
  - before: `DownloadService.kt`, a `dataSync` foreground service. It is disabled from Android 14 on
    (`res/values-v34`), so there is no falling back to it
- The queue (`DownloadQueue.kt`) runs one title at a time and is written to
  `noBackupFilesDir/downloads-queue.json` after every change. A title is known by its
  `destinationPath`. When the system kills the process and starts the service or the job again, the queue
  goes on without the app. After a reboot, before Android 14, it waits until the app is opened
- A download enqueued with `managedDownload(...)` starts again by itself after a cut, a server out of
  reach, a lost network or a full disk (`QueueRules.kt`). Without options, the first failure is final.
  After a full disk, a title whose size nothing tells waits for the app: it gets one try each time the
  app comes to the front. So does a conversion that got larger than its estimate: nothing tells how much
  room it needs
- The bytes go to `<destination>.part`, and `<destination>.part.validator` says which file of the
  server they are from. An original resumes from the byte it stopped at once the server has proved
  that the file is still the same (`ResumeValidation.kt`). A conversion starts over
- Address and custom headers are encrypted with a key of the Android Keystore, and leave the file when
  the download ends (`KeystoreSecretBox.kt`). If they can no longer be read, the title waits for the
  app to enqueue it again
- `startDownload` is outside of the queue: up to five at once, a single try, nothing kept. Explicit
  downloads ask for the job and go on if the system stops it. Automatic audio caching runs without
  requesting or holding a job
- When only Wi-Fi downloads remain and the queue is on cellular, the app asks for an unmetered job.
  If Android refuses the replacement, the app hands the current job back to release its wake lock
- The system holds a wake lock for as long as the job runs. So once a server has been out of reach, or
  the disk full, for ten tries a minute apart and nothing else can start, the job is given back
  (`QueueRules.isLongWait`). The system starts it again after 1 minute, then 2, 3 and so on, for one try
  each time. That is at the earliest: it does not wake a sleeping device up for it. With the app in front the job stays, and opening the app asks for a new one at once. The
  service is never given back: it lets the device sleep during such a wait
- If the app may not run such jobs at all (`canRunUserInitiatedJobs()`), the queue runs without one
  while the app is in front, and stops when it is left
- The files without an Android import have JVM tests:
  `cd android && ./gradlew :background-downloader:testDebugUnitTest`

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

- iOS cancels the running transfers when the user force-quits the app. A managed download starts again at the next launch
- The OS manages download priority and may pause downloads to save battery
- Android shows a system notification for ongoing downloads. With `metadata`, it has the title and what
  the download does or waits for, in the words of `metadata.labels`. The bar is only there
  while it downloads: folded, Android 16 shows the bar in place of the text
- Downloads over cellular are allowed by default on both platforms
