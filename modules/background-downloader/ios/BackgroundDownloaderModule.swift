import ExpoModulesCore
import Foundation
import os

/// Unified-log diagnostics for the background wake chain. `print` is invisible in release builds;
/// these lines are readable from Console.app or `log show` on an untethered device — the only way
/// to see whether iOS actually resumed the app for a background completion.
let backgroundDownloaderLog = Logger(
  subsystem: "com.fredrikburmester.streamyfin",
  category: "BackgroundDownloader"
)

enum DownloadError: Error {
  case invalidURL
  case fileOperationFailed
  case downloadFailed
}

/// Live Activity metadata handed down from JS at enqueue time. Entirely optional — a download
/// without it still works, it just never surfaces on the Lock Screen. All user-visible strings are
/// resolved in JS so translations stay single-sourced in `translations/*.json`.
struct DownloadMetadataRecord: Record {
  @Field var itemId: String = ""
  @Field var title: String = ""
  @Field var subtitle: String = ""
  @Field var posterFileName: String?
  @Field var estimatedTotalBytes: Double = 0
  @Field var labels: [String: String] = [:]

  func toMetadata() -> DownloadActivityMetadata {
    DownloadActivityMetadata(
      itemId: itemId,
      title: title,
      subtitle: subtitle,
      posterFileName: posterFileName,
      estimatedTotalBytes: Int64(max(estimatedTotalBytes, 0)),
      labels: labels
    )
  }
}

// Separate delegate class to handle URLSession callbacks
class DownloadSessionDelegate: NSObject, URLSessionDownloadDelegate {
  weak var module: BackgroundDownloaderModule?

  init(module: BackgroundDownloaderModule) {
    self.module = module
    super.init()
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64,
    totalBytesExpectedToWrite: Int64
  ) {
    module?.handleProgress(
      taskId: downloadTask.taskIdentifier,
      bytesWritten: totalBytesWritten,
      totalBytes: totalBytesExpectedToWrite
    )
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {
    backgroundDownloaderLog.notice(
      "didFinishDownloadingTo delivered for task \(downloadTask.taskIdentifier)"
    )
    // A 401/404 still delivers a "finished" download - the body is the error
    // page. Treat any non-2xx as a failure so it is not saved as media.
    if let response = downloadTask.response as? HTTPURLResponse,
      !(200...299).contains(response.statusCode)
    {
      module?.handleError(
        taskId: downloadTask.taskIdentifier,
        error: NSError(
          domain: "BackgroundDownloader",
          code: response.statusCode,
          userInfo: [
            NSLocalizedDescriptionKey: "HTTP error: \(response.statusCode)"
          ]
        )
      )
      return
    }
    module?.handleDownloadComplete(
      taskId: downloadTask.taskIdentifier,
      location: location,
      downloadTask: downloadTask
    )
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didCompleteWithError error: Error?
  ) {
    if let error = error {
      let nsError = error as NSError
      backgroundDownloaderLog.error(
        "Task \(task.taskIdentifier) failed: \(nsError.domain, privacy: .public) code \(nsError.code)"
      )
      module?.handleError(taskId: task.taskIdentifier, error: error)
    }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    backgroundDownloaderLog.notice("All background session events delivered")
    DispatchQueue.main.async {
      if let completion = BackgroundDownloaderModule.backgroundCompletionHandler {
        backgroundDownloaderLog.notice("Calling stored background completion handler")
        completion()
        BackgroundDownloaderModule.backgroundCompletionHandler = nil
      } else {
        backgroundDownloaderLog.notice(
          "No background completion handler stored (foreground delivery)"
        )
      }
    }
  }
}

public class BackgroundDownloaderModule: Module {
  fileprivate static var backgroundCompletionHandler: (() -> Void)?

  /// Confines every piece of mutable download state below. The module is entered from several
  /// unrelated execution contexts — Expo function bodies, the URLSession delegate queue, and
  /// `getAllTasks` completion handlers — and plain Swift collections must never be touched from two
  /// of them at once. Methods suffixed `Locked` assume they are already running on this queue and
  /// must not be called from anywhere else.
  private let stateQueue = DispatchQueue(
    label: "com.fredrikburmester.streamyfin.backgrounddownloader.state"
  )
  private var session: URLSession?
  private var sessionDelegate: DownloadSessionDelegate?
  private var downloadTasks: [Int: DownloadTaskInfo] = [:]
  /// Task ids restored from the persisted store at launch. Their headers are gone (credentials
  /// are never persisted), which is what a fresh retry after stale resume data must not forget.
  private var restoredTaskIds: Set<Int> = []
  private var downloadQueue: [QueuedDownloadInfo] = []
  private var lastProgressTime: [Int: Date] = [:]
  /// Downloads the user paused, by Jellyfin item id. While any is here the queue is held: pausing
  /// is how someone stops all transfers (leaving Wi-Fi), and the next queued item starting on its
  /// own would undo that.
  private var pausedDownloads: [String: PausedDownloadInfo] = [:]
  /// Tasks cancelled to produce resume data. Their cancellation reaches `handleErrorLocked` like
  /// any other, and must neither advance the queue nor read as a failure.
  private var pausingTaskIds: Set<Int> = []
  /// Bumped by `cancelAllDownloads`. A pause still producing its resume data when everything is
  /// cancelled must not then save a paused record, which would hold the queue with no card left
  /// to resume or cancel it from.
  private var pauseGeneration = 0
  /// Tasks `cancelDownload` stopped while a pause (the user's, or one native made after a lost
  /// connection) was still producing its outcome. The tombstone is what tells that outcome it
  /// lost: without it, a pause landing after JS dropped its record and card saves a paused
  /// record nothing can reach, holding the queue forever. Session task identifiers are not
  /// reused within a session, so an entry consumed (or left when neither outcome ever lands)
  /// cannot shadow a later task.
  private var cancelledTaskIds: Set<Int> = []
  /// Tasks created from saved resume data. If such a task fails before completing, the data was
  /// stale (the file changed, the credentials rotated, the system's temporary data is gone):
  /// the download starts over with the request JS handed to the resume, instead of failing --
  /// and being deleted by JS -- over data native chose.
  private var resumedFromResumeDataTaskIds: Set<Int> = []
  /// Mirrors the JS `showDownloadLiveActivity` setting. Gates both the module's own activity
  /// (also gated inside the controller) and the continued-processing keeper, whose system UI is
  /// equally lock-screen download UI the user asked to turn off.
  private var downloadActivityUIEnabled = true
  /// Heartbeat throttle for the unified log — proves whether progress callbacks are being
  /// delivered while backgrounded without flooding the log.
  private var lastProgressLogTime = Date.distantPast
  private let taskStore = DownloadTaskStore()

  /// Mirrors `downloadTasks` into the App Group so a transfer that finishes after the app is
  /// terminated can still be resolved when iOS relaunches us.
  private func persistTasksLocked() {
    taskStore.save(downloadTasks)
  }

  public func definition() -> ModuleDefinition {
    Name("BackgroundDownloader")

    Events(
      "onDownloadProgress",
      "onDownloadComplete",
      "onDownloadError",
      "onDownloadStarted",
      "onDownloadPaused"
    )

    OnCreate {
      self.stateQueue.sync {
        // Restore tasks left behind by a previous process before reconnecting to the session, so a
        // download that completed while we were dead can still be moved into place.
        self.downloadTasks = self.taskStore.load()
        self.downloadQueue = self.taskStore.loadQueue()
        self.pausedDownloads = self.taskStore.loadPaused()
        // A pause is written before its task record is forgotten, so a process death between
        // the two writes restores both. The pause is the newer record -- a task and a pause for
        // one item never coexist otherwise -- and the session task behind it was cancelled:
        // drop the stale task record so it cannot shadow the pause. Left in place,
        // resumeDownload would adopt that dead task, delete the pause and its resume data, and
        // return a task id nothing is running.
        let pausedItemIds = Set(self.pausedDownloads.keys)
        let shadowedTaskIds = self.downloadTasks.compactMap { taskId, info -> Int? in
          guard let itemId = info.metadata?.itemId, pausedItemIds.contains(itemId) else {
            return nil
          }
          return taskId
        }
        if !shadowedTaskIds.isEmpty {
          for taskId in shadowedTaskIds {
            self.downloadTasks.removeValue(forKey: taskId)
          }
          self.persistTasksLocked()
        }
        self.restoredTaskIds = Set(self.downloadTasks.keys)
        self.resumedFromResumeDataTaskIds = Set(
          self.downloadTasks.filter { $0.value.resumedFromResumeData == true }.keys)
        self.taskStore.sweepResumeData(
          referencedFileNames: Set(self.pausedDownloads.values.compactMap(\.resumeDataFileName)))
        backgroundDownloaderLog.notice(
          "Module created: restored \(self.downloadTasks.count) task(s), \(self.downloadQueue.count) queued"
        )
        self.initializeSessionLocked()
        self.reconcileLiveActivitiesLocked()
        self.queueDidChangeLocked()
        // Re-arm a queue that outlived its process. No-op while a restored task is still
        // in flight; if that task is actually gone (force-quit cancels transfers), the session
        // delivers its cancellation error shortly after reconnecting, and handleError advances
        // the queue from there.
        self.processNextInQueueSafelyLocked()
      }
    }

    Function("setLiveActivityEnabled") { (enabled: Bool) in
      self.stateQueue.sync {
        self.downloadActivityUIEnabled = enabled
      }
      #if os(iOS)
        if #available(iOS 16.2, *) {
          DownloadLiveActivityController.shared.setEnabled(enabled)
        }
      #endif
      #if os(iOS) && compiler(>=6.2)
        // Turning the setting off must drop the system pill too, not just the card — finish a
        // keeper task that is already running. The transfer itself continues in the background
        // session; the process just suspends and the completion wake handles the rest.
        if #available(iOS 26.0, *), !enabled {
          DownloadContinuedProcessingKeeper.shared.finish()
        }
      #endif
    }

    /// Path of the App Group directory the widget extension can read. JS stages poster images here,
    /// since the extension has no access to the app's Documents directory.
    Function("getLiveActivityDirectory") { () -> String? in
      #if os(iOS)
        guard let directory = DownloadActivitySharedContainer.directory else { return nil }
        try? FileManager.default.createDirectory(
          at: directory,
          withIntermediateDirectories: true
        )
        return directory.path
      #else
        return nil
      #endif
    }

    AsyncFunction("startDownload") {
      (urlString: String, destinationPath: String?, metadata: DownloadMetadataRecord?,
        headers: [String: String]?) -> Int in
      try self.stateQueue.sync {
        try self.beginDownloadLocked(
          urlString: urlString,
          destinationPath: destinationPath,
          metadata: metadata?.toMetadata(),
          headers: headers
        )
      }
    }

    AsyncFunction("enqueueDownload") {
      (urlString: String, destinationPath: String?, metadata: DownloadMetadataRecord?,
        headers: [String: String]?) -> Int in
      try self.stateQueue.sync { () throws -> Int in
        let wasEmpty = self.downloadQueue.isEmpty
        self.downloadQueue.append(
          QueuedDownloadInfo(
            url: urlString,
            destinationPath: destinationPath,
            metadata: metadata?.toMetadata(),
            headers: headers
          )
        )
        self.queueDidChangeLocked()

        // If queue was empty and no active downloads, start processing immediately
        if wasEmpty {
          return try self.processNextInQueueLocked()
        }

        // Return placeholder taskId for queued items
        return -1
      }
    }

    Function("cancelDownload") { (taskId: Int) in
      self.cancelLiveActivity(taskId: taskId)
      // Native may have paused the task itself (connection lost) before JS heard of it, and JS
      // cancels by the task id it still has. The pause must go too, or it holds the queue with no
      // card left to resume or cancel it from.
      self.stateQueue.sync {
        // Tombstone first, whatever state the task is in: a pause outcome still in flight for
        // this task must find the cancel here rather than save a record JS has dropped.
        self.cancelledTaskIds.insert(taskId)
        guard let paused = self.pausedDownloads.first(where: { $0.value.taskId == taskId })
        else { return }
        self.pausedDownloads.removeValue(forKey: paused.key)
        if let fileName = paused.value.resumeDataFileName {
          self.taskStore.deleteResumeData(fileName: fileName)
        }
        self.taskStore.savePaused(self.pausedDownloads)
        self.processNextInQueueSafelyLocked()
      }
      let session = self.stateQueue.sync { self.session }
      session?.getAllTasks { tasks in
        for task in tasks where task.taskIdentifier == taskId {
          task.cancel()
          self.stateQueue.async {
            self.downloadTasks.removeValue(forKey: taskId)
            self.persistTasksLocked()
          }
        }
      }
    }

    /// Resolves "kept" when the transfer can continue from where it stopped, "discarded" when it was
    /// stopped but has to start again (no resume data: transcodes, servers without range support),
    /// and "failed" when there was nothing to pause, e.g. the transfer had just finished.
    AsyncFunction("pauseDownload") { (taskId: Int, promise: Promise) in
      let (session, generation) = self.stateQueue.sync { () -> (URLSession?, Int) in
        guard self.downloadTasks[taskId]?.metadata?.itemId != nil else {
          return (nil, self.pauseGeneration)
        }
        self.pausingTaskIds.insert(taskId)
        return (self.session, self.pauseGeneration)
      }
      guard let session else {
        promise.resolve("failed")
        return
      }
      session.getAllTasks { tasks in
        guard
          let task = tasks.first(where: { $0.taskIdentifier == taskId })
            as? URLSessionDownloadTask
        else {
          self.stateQueue.async { self.pausingTaskIds.remove(taskId) }
          promise.resolve("failed")
          return
        }
        task.cancel(byProducingResumeData: { resumeData in
          self.stateQueue.async {
            promise.resolve(
              self.didPauseLocked(taskId: taskId, resumeData: resumeData, generation: generation)
            )
          }
        })
      }
    }

    /// Continues a paused download from its resume data, or starts it again when there is none —
    /// including when native never knew of the pause (the record outlived this store). Arguments
    /// are the ones the download was first enqueued with.
    AsyncFunction("resumeDownload") {
      (itemId: String, urlString: String, destinationPath: String?,
        metadata: DownloadMetadataRecord?, headers: [String: String]?) -> Int in
      try self.stateQueue.sync {
        // Validate before consuming anything: a rejected URL must leave the pause (and its
        // resume data) intact for a corrected retry.
        guard URL(string: urlString) != nil else { throw DownloadError.invalidURL }
        // Already resuming or running for this item (a previous process began the resume and
        // JS never recorded its task): hand back that task instead of starting a second
        // transfer to the same destination.
        if let existingTaskId = self.downloadTasks.first(where: {
          $0.value.metadata?.itemId == itemId
        })?.key {
          if let paused = self.pausedDownloads.removeValue(forKey: itemId) {
            if let fileName = paused.resumeDataFileName {
              self.taskStore.deleteResumeData(fileName: fileName)
            }
            self.taskStore.savePaused(self.pausedDownloads)
          }
          return existingTaskId
        }
        let paused = self.pausedDownloads.removeValue(forKey: itemId)
        self.taskStore.savePaused(self.pausedDownloads)
        let resumeData = paused?.resumeDataFileName.flatMap {
          self.taskStore.takeResumeData(fileName: $0)
        }
        backgroundDownloaderLog.notice(
          "Resuming paused download \(resumeData == nil ? "from the start" : "from resume data", privacy: .public)"
        )
        do {
          return try self.beginDownloadLocked(
            urlString: urlString,
            destinationPath: destinationPath,
            metadata: metadata?.toMetadata() ?? paused?.metadata,
            headers: headers,
            resumeData: resumeData
          )
        } catch {
          // Nothing was created, so put the record back: the card it belongs to must still be
          // resumable or cancellable instead of vanishing. The resume data was consumed, so
          // this pause now resumes from the first byte.
          if let paused {
            self.pausedDownloads[itemId] = PausedDownloadInfo(
              url: paused.url,
              destinationPath: paused.destinationPath,
              metadata: paused.metadata,
              resumeDataFileName: nil
            )
            self.taskStore.savePaused(self.pausedDownloads)
          }
          throw error
        }
      }
    }

    Function("cancelPausedDownload") { (itemId: String, _: String?) in
      let racedTaskId: Int? = self.stateQueue.sync {
        if let paused = self.pausedDownloads.removeValue(forKey: itemId) {
          if let fileName = paused.resumeDataFileName {
            self.taskStore.deleteResumeData(fileName: fileName)
          }
          self.taskStore.savePaused(self.pausedDownloads)
        }
        // A resume that already passed its checks may have started a transfer JS still shows
        // as paused: tombstone and forget it here (Android cancels its call likewise), or only
        // the started event reaching a JS runtime with no record would stop it.
        let raced = self.downloadTasks.first(where: { $0.value.metadata?.itemId == itemId })?.key
        if let raced {
          self.cancelledTaskIds.insert(raced)
          self.resumedFromResumeDataTaskIds.remove(raced)
          self.downloadTasks.removeValue(forKey: raced)
          self.persistTasksLocked()
        }
        // Unconditional: a failed begin during resume can strand the queue behind a pause
        // native no longer holds, and only an event reaching here restarts it.
        self.processNextInQueueSafelyLocked()
        return raced
      }
      if let racedTaskId {
        let session = self.stateQueue.sync { self.session }
        session?.getAllTasks { tasks in
          for task in tasks where task.taskIdentifier == racedTaskId {
            task.cancel()
          }
        }
      }
    }

    /// JS hands back a pause native has no record of, so the queue is held again. iOS persists its
    /// pauses, so this only fires when that store was lost; the pause then has no resume data and
    /// resuming starts from the first byte.
    Function("restorePausedDownload") { (itemId: String, urlString: String, destinationPath: String?) in
      self.stateQueue.sync {
        guard self.pausedDownloads[itemId] == nil else { return }
        self.pausedDownloads[itemId] = PausedDownloadInfo(
          url: urlString,
          destinationPath: destinationPath,
          metadata: nil,
          resumeDataFileName: nil
        )
        self.taskStore.savePaused(self.pausedDownloads)
      }
    }

    Function("cancelQueuedDownload") { (url: String) in
      // Remove from queue by URL
      self.stateQueue.sync {
        self.downloadQueue.removeAll { queuedItem in
          queuedItem.url == url
        }
        self.queueDidChangeLocked()
      }
    }

    Function("cancelAllDownloads") {
      self.cancelAllLiveActivities()
      // Clear the queue as well (Android already does) — otherwise the cancellation callbacks
      // would immediately start the next queued item, resurrecting what was just cancelled.
      let (session, cancelledTaskIds) = self.stateQueue.sync { () -> (URLSession?, Set<Int>) in
        self.downloadQueue.removeAll()
        self.queueDidChangeLocked()
        for paused in self.pausedDownloads.values {
          if let fileName = paused.resumeDataFileName {
            self.taskStore.deleteResumeData(fileName: fileName)
          }
        }
        self.pausedDownloads.removeAll()
        self.taskStore.savePaused(self.pausedDownloads)
        self.pauseGeneration += 1
        // Forgotten now, not once the session has listed its tasks: a connection-loss error in
        // between would otherwise find its task and save a pause that outlives the cancel.
        let cancelledTaskIds = Set(self.downloadTasks.keys)
        self.downloadTasks.removeAll()
        self.persistTasksLocked()
        return (self.session, cancelledTaskIds)
      }
      session?.getAllTasks { tasks in
        // A download started after this cancel (its task is tracked again) is not the user's to
        // lose here. Tasks nothing tracks are leftovers and go too.
        let tracked = self.stateQueue.sync { Set(self.downloadTasks.keys) }
        for task in tasks
        where cancelledTaskIds.contains(task.taskIdentifier)
          || !tracked.contains(task.taskIdentifier)
        {
          task.cancel()
        }
        self.stateQueue.async {
          self.finishContinuedProcessingIfIdleLocked()
        }
      }
    }

    AsyncFunction("getActiveDownloads") { () -> [[String: Any]] in
      // IDs known before the session is listed: the snapshot fallback in activeDownloadEntries
      // is only for tasks created during the listing, never for restored records the session
      // has not (yet) listed.
      let (session, preEnumerationTaskIds) = self.stateQueue.sync {
        (self.session, Set(self.downloadTasks.keys))
      }
      let tasks = await session?.allTasks ?? []
      return self.activeDownloadEntries(
        sessionTasks: tasks, enumeratedBeforeIds: preEnumerationTaskIds)
    }
  }

  /// Running, queued and paused entries for `getActiveDownloads`. The snapshot is taken after the
  /// session listed its tasks, in one stateQueue block: a pause that lands while the session is
  /// queried is then either a task still listed or a paused record, never missing from both. The
  /// same holds for an item dequeued and started.
  private func activeDownloadEntries(
    sessionTasks: [URLSessionTask], enumeratedBeforeIds: Set<Int>
  ) -> [[String: Any]] {
    let (tasksSnapshot, queueSnapshot, pausedSnapshot) = stateQueue.sync {
      (downloadTasks, downloadQueue, pausedDownloads)
    }

    var running = sessionTasks.compactMap { task -> [String: Any]? in
      guard task is URLSessionDownloadTask, let info = tasksSnapshot[task.taskIdentifier] else {
        return nil
      }
      var entry: [String: Any] = [
        "taskId": task.taskIdentifier,
        "url": info.url,
        "state": "running"
      ]
      if let itemId = info.metadata?.itemId {
        entry["itemId"] = itemId
      }
      if let destinationPath = info.destinationPath {
        entry["destinationPath"] = destinationPath
      }
      return entry
    }
    // The other direction of the same race: a task created (a resume, a dequeue) after the
    // session listed its tasks is in neither that list nor a paused record the resume consumed.
    // The snapshot, taken after the listing, is the later truth for those -- but only for ids
    // that did not exist before the listing: a restored record the session omits is not a
    // running transfer (its completion callback can still arrive and resolve it).
    let sessionTaskIds = Set(sessionTasks.map(\.taskIdentifier))
    for (taskId, info) in tasksSnapshot
    where !sessionTaskIds.contains(taskId) && !enumeratedBeforeIds.contains(taskId) {
      var entry: [String: Any] = [
        "taskId": taskId,
        "url": info.url,
        "state": "running"
      ]
      if let itemId = info.metadata?.itemId {
        entry["itemId"] = itemId
      }
      if let destinationPath = info.destinationPath {
        entry["destinationPath"] = destinationPath
      }
      running.append(entry)
    }
    let queued = queueSnapshot.map { queued -> [String: Any] in
      var entry: [String: Any] = [
        "taskId": -1,
        "url": queued.url,
        "state": "queued"
      ]
      if let itemId = queued.metadata?.itemId {
        entry["itemId"] = itemId
      }
      if let destinationPath = queued.destinationPath {
        entry["destinationPath"] = destinationPath
      }
      return entry
    }
    let paused = pausedSnapshot.map { paused -> [String: Any] in
      var entry: [String: Any] = [
        "taskId": -1,
        "url": paused.value.url,
        "itemId": paused.key,
        "state": "paused"
      ]
      if let destinationPath = paused.value.destinationPath {
        entry["destinationPath"] = destinationPath
      }
      // Whether a resume continues the saved bytes. JS resets the card's progress when this is
      // false, so a pause that kept nothing (a transcode, a failed resume-data write, expired
      // data) never shows a percentage the next resume cannot reach.
      entry["kept"] = paused.value.resumeDataFileName != nil
      return entry
    }
    return running + queued + paused
  }

  private func initializeSessionLocked() {
    let config = URLSessionConfiguration.background(
      withIdentifier: "com.fredrikburmester.streamyfin.backgrounddownloader"
    )
    config.allowsCellularAccess = true
    config.sessionSendsLaunchEvents = true
    config.isDiscretionary = false

    self.sessionDelegate = DownloadSessionDelegate(module: self)
    self.session = URLSession(
      configuration: config,
      delegate: self.sessionDelegate,
      delegateQueue: nil
    )

    backgroundDownloaderLog.notice("Background URLSession initialized")
  }

  /// Creates the URLSession task and all bookkeeping for one download. Shared by `startDownload`
  /// and the queue processor so the two can never drift apart again.
  private func beginDownloadLocked(
    urlString: String,
    destinationPath: String?,
    metadata: DownloadActivityMetadata?,
    headers: [String: String]? = nil,
    resumeData: Data? = nil
  ) throws -> Int {
    guard let url = URL(string: urlString) else {
      throw DownloadError.invalidURL
    }

    if session == nil {
      initializeSessionLocked()
    }

    guard let session = self.session else {
      throw DownloadError.downloadFailed
    }

    // Create a URLRequest to ensure proper handling
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.timeoutInterval = 300
    headers?.forEach { key, value in
      request.setValue(value, forHTTPHeaderField: key)
    }

    // A fresh start for an item native still holds paused supersedes that pause: leaving it
    // would keep the queue held behind a record nobody can resume from (the JS flow and the
    // queue gate already prevent this path; a direct startDownload bypasses the gate).
    if let itemId = metadata?.itemId, let paused = pausedDownloads.removeValue(forKey: itemId) {
      if let fileName = paused.resumeDataFileName {
        taskStore.deleteResumeData(fileName: fileName)
      }
      taskStore.savePaused(pausedDownloads)
    }

    // Resume data carries the original request, headers included.
    let task =
      resumeData.map { session.downloadTask(withResumeData: $0) }
      ?? session.downloadTask(with: request)
    let taskId = task.taskIdentifier
    if resumeData != nil {
      resumedFromResumeDataTaskIds.insert(taskId)
    }

    downloadTasks[taskId] = DownloadTaskInfo(
      url: urlString,
      destinationPath: destinationPath,
      metadata: metadata,
      headers: headers,
      resumedFromResumeData: resumeData != nil ? true : nil
    )
    persistTasksLocked()

    task.resume()

    backgroundDownloaderLog.notice(
      "Started download task \(taskId), \(self.downloadQueue.count) queued behind it"
    )

    startLiveActivity(taskId: taskId, metadata: metadata)
    startContinuedProcessingLocked(metadata: metadata)

    var payload: [String: Any] = [
      "taskId": taskId,
      "url": urlString
    ]
    if let itemId = metadata?.itemId {
      payload["itemId"] = itemId
    }
    sendEvent("onDownloadStarted", payload)

    return taskId
  }

  // MARK: - Delegate entry points
  // Called on the URLSession delegate queue; each hops onto stateQueue before touching state.

  func handleProgress(taskId: Int, bytesWritten: Int64, totalBytes: Int64) {
    stateQueue.async {
      self.handleProgressLocked(taskId: taskId, bytesWritten: bytesWritten, totalBytes: totalBytes)
    }
  }

  func handleDownloadComplete(taskId: Int, location: URL, downloadTask: URLSessionDownloadTask) {
    // The temporary file at `location` is only valid until the delegate callback returns, so this
    // hop must be synchronous — the file is moved before control goes back to URLSession. Safe
    // because stateQueue never blocks on the delegate queue in return.
    stateQueue.sync {
      self.handleDownloadCompleteLocked(taskId: taskId, location: location, downloadTask: downloadTask)
    }
  }

  func handleError(taskId: Int, error: Error) {
    // Synchronous for the same reason as handleDownloadComplete: when a transfer fails while the
    // app is backgrounded, the next queued download must be created before the delegate queue
    // drains and urlSessionDidFinishEvents lets the system re-suspend the process. An async hop
    // here races that suspension.
    stateQueue.sync {
      self.handleErrorLocked(taskId: taskId, error: error)
    }
  }

  // MARK: - Handlers (stateQueue-confined)

  private func handleProgressLocked(taskId: Int, bytesWritten: Int64, totalBytes: Int64) {
    let progress = totalBytes > 0
      ? Double(bytesWritten) / Double(totalBytes)
      : 0.0

    // Fed every callback, not just the throttled ones — the controller does its own rate limiting
    // and wants the finer samples for its speed average.
    updateLiveActivity(taskId: taskId, bytesWritten: bytesWritten, totalBytes: totalBytes)
    updateContinuedProcessingLocked(
      taskId: taskId,
      bytesWritten: bytesWritten,
      totalBytes: totalBytes
    )

    // Throttle progress updates: only send every 500ms
    let lastTime = lastProgressTime[taskId] ?? Date.distantPast
    let now = Date()
    let timeDiff = now.timeIntervalSince(lastTime)

    if now.timeIntervalSince(lastProgressLogTime) >= 10 {
      backgroundDownloaderLog.notice(
        "Progress delivering for task \(taskId): \(bytesWritten) / \(totalBytes) bytes"
      )
      lastProgressLogTime = now
    }

    // Send if 500ms passed
    if timeDiff >= 0.5 {
      var payload: [String: Any] = [
        "taskId": taskId,
        "bytesWritten": bytesWritten,
        "totalBytes": totalBytes,
        "progress": progress
      ]
      if let itemId = downloadTasks[taskId]?.metadata?.itemId {
        payload["itemId"] = itemId
      }
      sendEvent("onDownloadProgress", payload)

      lastProgressTime[taskId] = now
    }
  }

  private func handleDownloadCompleteLocked(
    taskId: Int,
    location: URL,
    downloadTask: URLSessionDownloadTask
  ) {
    guard let taskInfo = downloadTasks[taskId] else {
      backgroundDownloaderLog.error("Completion for task \(taskId) but no task info was found")
      finishLiveActivity(taskId: taskId, state: .failed)
      self.sendEvent("onDownloadError", [
        "taskId": taskId,
        "error": "Download task info not found"
      ])
      // A cancel that removed the task info before this callback ran is the usual way here. The
      // transfer finished, so no cancellation error follows for handleErrorLocked to advance the
      // queue from; without this the downloads queued behind it would wait for the next launch.
      lastProgressTime.removeValue(forKey: taskId)
      resumedFromResumeDataTaskIds.remove(taskId)
      processNextInQueueSafelyLocked()
      return
    }

    // A non-2xx response still "completes" the transfer, but the file on disk
    // is the server's error body (auth page, JSON error), not the media.
    // Recording it as a successful download only fails much later, at
    // playback, so surface it as a download error here. (Android already
    // rejects these in OkHttpDownloadManager.)
    if let httpResponse = downloadTask.response as? HTTPURLResponse,
       !(200...299).contains(httpResponse.statusCode) {
      // A resumed task answered with an error status is stale resume data (the request it
      // carries is no longer accepted), not a failed download: restart it fresh, as the error
      // path does. The error body in `location` is discarded with the task.
      if retryFreshAfterResumeDataLocked(taskId: taskId) {
        return
      }
      backgroundDownloaderLog.error(
        "Task \(taskId) finished with HTTP \(httpResponse.statusCode); treating as failure"
      )
      finishLiveActivity(taskId: taskId, state: .failed)

      var payload: [String: Any] = [
        "taskId": taskId,
        "error": "Server responded with HTTP \(httpResponse.statusCode)"
      ]
      if let itemId = taskInfo.metadata?.itemId {
        payload["itemId"] = itemId
      }
      sendEvent("onDownloadError", payload)

      downloadTasks.removeValue(forKey: taskId)
      resumedFromResumeDataTaskIds.remove(taskId)
      lastProgressTime.removeValue(forKey: taskId)
      persistTasksLocked()

      processNextInQueueSafelyLocked()
      return
    }

    let fileManager = FileManager.default

    do {
      let destinationURL: URL
      let documentsDir = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first!

      if let customPath = taskInfo.destinationPath {
        // Stored when the download was queued, possibly before an update moved the container.
        destinationURL = URL(
          fileURLWithPath: AppContainerPath.current(customPath, documents: documentsDir))
      } else {
        let filename = downloadTask.response?.suggestedFilename
          ?? downloadTask.originalRequest?.url?.lastPathComponent
          ?? "download_\(taskId)"
        destinationURL = documentsDir.appendingPathComponent(filename)
      }

      if fileManager.fileExists(atPath: destinationURL.path) {
        try fileManager.removeItem(at: destinationURL)
      }

      let destinationDirectory = destinationURL.deletingLastPathComponent()
      if !fileManager.fileExists(atPath: destinationDirectory.path) {
        try fileManager.createDirectory(
          at: destinationDirectory,
          withIntermediateDirectories: true,
          attributes: nil
        )
      }

      try fileManager.moveItem(at: location, to: destinationURL)

      backgroundDownloaderLog.notice("Task \(taskId) completed; file moved into place")

      finishLiveActivity(taskId: taskId, state: .completed)

      var payload: [String: Any] = [
        "taskId": taskId,
        "filePath": destinationURL.path,
        "url": taskInfo.url
      ]
      if let itemId = taskInfo.metadata?.itemId {
        payload["itemId"] = itemId
      }
      sendEvent("onDownloadComplete", payload)

      downloadTasks.removeValue(forKey: taskId)
      resumedFromResumeDataTaskIds.remove(taskId)
      lastProgressTime.removeValue(forKey: taskId)
      persistTasksLocked()

      processNextInQueueSafelyLocked()
    } catch {
      backgroundDownloaderLog.error(
        "Task \(taskId) file operation failed: \(error.localizedDescription, privacy: .public)"
      )
      finishLiveActivity(taskId: taskId, state: .failed)

      var payload: [String: Any] = [
        "taskId": taskId,
        "error": "File operation failed: \(error.localizedDescription)"
      ]
      if let itemId = taskInfo.metadata?.itemId {
        payload["itemId"] = itemId
      }
      sendEvent("onDownloadError", payload)

      downloadTasks.removeValue(forKey: taskId)
      resumedFromResumeDataTaskIds.remove(taskId)
      lastProgressTime.removeValue(forKey: taskId)
      persistTasksLocked()

      processNextInQueueSafelyLocked()
    }
  }

  /// Restarts, with a fresh request, a task created from resume data that failed before
  /// completing: the data was stale (the file changed, the credentials it embeds rotated, the
  /// system's temporary data is gone), which is native's failure to recover from, not the
  /// download's. Assumes stateQueue. The fresh task is not flagged, so it fails normally.
  private func retryFreshAfterResumeDataLocked(taskId: Int) -> Bool {
    // A user cancel of this task wins over the retry, as it wins over a pause: restarting a
    // cancelled download would resurrect a transfer JS has dropped its card for.
    if cancelledTaskIds.contains(taskId) {
      resumedFromResumeDataTaskIds.remove(taskId)
      return false
    }
    guard resumedFromResumeDataTaskIds.remove(taskId) != nil,
      let info = downloadTasks[taskId]
    else { return false }
    // A task restored from a previous process lost its headers (credentials are deliberately
    // not persisted). A fresh retry would go out unauthenticated and a gateway would refuse
    // it, so hand the download back to JS as a pause instead: resuming from there resolves
    // the current headers and starts it over. In-process retries still carry their headers.
    if restoredTaskIds.contains(taskId), info.headers == nil,
      let itemId = info.metadata?.itemId
    {
      restoredTaskIds.remove(taskId)
      pausedDownloads[itemId] = PausedDownloadInfo(
        url: info.url,
        destinationPath: info.destinationPath,
        metadata: info.metadata,
        resumeDataFileName: nil,
        taskId: taskId
      )
      taskStore.savePaused(pausedDownloads)
      downloadTasks.removeValue(forKey: taskId)
      lastProgressTime.removeValue(forKey: taskId)
      persistTasksLocked()
      cancelLiveActivity(taskId: taskId)
      backgroundDownloaderLog.notice(
        "Task \(taskId) failed from stale resume data after a relaunch; paused for a fresh resume")
      sendEvent("onDownloadPaused", [
        "taskId": taskId, "itemId": itemId, "reason": "stale", "kept": false,
      ])
      finishContinuedProcessingIfIdleLocked()
      return true
    }
    do {
      _ = try beginDownloadLocked(
        urlString: info.url,
        destinationPath: info.destinationPath,
        metadata: info.metadata,
        headers: info.headers
      )
      // Only once the fresh task exists: if it could not be created, the caller still finds
      // this task's info (and its item id) to report the original failure against.
      downloadTasks.removeValue(forKey: taskId)
      lastProgressTime.removeValue(forKey: taskId)
      persistTasksLocked()
      backgroundDownloaderLog.notice(
        "Task \(taskId) failed from stale resume data; restarted from the start")
      return true
    } catch {
      backgroundDownloaderLog.error(
        "Restarting after stale resume data failed: \(error.localizedDescription, privacy: .public)")
      return false
    }
  }

  private func handleErrorLocked(taskId: Int, error: Error) {
    let nsError = error as NSError
    let isCancelled =
      nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled

    // The pause's own cancellation. didPauseLocked does the bookkeeping, before or after this.
    if isCancelled, pausingTaskIds.remove(taskId) != nil {
      lastProgressTime.removeValue(forKey: taskId)
      return
    }

    if isCancelled {
      cancelledTaskIds.remove(taskId)
    }

    // Stale resume data first, except for a connection loss: that is not stale data, it is
    // the network going away mid-resume, and restarting it from byte zero would throw away
    // the progress the resume data still holds. Those pause below with their resume data
    // kept, like any other interrupted transfer. A fresh start that itself loses its
    // connection likewise pauses.
    if !isCancelled, !isConnectionLossError(error as NSError),
      retryFreshAfterResumeDataLocked(taskId: taskId)
    {
      return
    }

    if !isCancelled, pauseAfterConnectionLossLocked(taskId: taskId, error: error as NSError) {
      return
    }
    let itemId = downloadTasks[taskId]?.metadata?.itemId

    if isCancelled {
      backgroundDownloaderLog.notice("Task \(taskId) cancelled")
      // JS drives cancellation, so it has usually dismissed the activity already; this covers
      // cancels that originate anywhere else.
      cancelLiveActivity(taskId: taskId)
    } else {
      finishLiveActivity(taskId: taskId, state: .failed)

      var payload: [String: Any] = [
        "taskId": taskId,
        "error": error.localizedDescription
      ]
      if let itemId {
        payload["itemId"] = itemId
      }
      sendEvent("onDownloadError", payload)
    }

    downloadTasks.removeValue(forKey: taskId)
    resumedFromResumeDataTaskIds.remove(taskId)
    lastProgressTime.removeValue(forKey: taskId)
    persistTasksLocked()

    // Process next item in queue (whether cancelled or errored)
    processNextInQueueSafelyLocked()
  }

  /// A background session mostly waits out a dropped connection, but when it does give up on one
  /// a download with an item id becomes a pause, as if the user had tapped it, instead of a
  /// failure that throws the bytes (and the record) away. The error carries resume data only
  /// when the server supports resuming -- a transcode never does -- so without it the pause
  /// keeps nothing and resuming starts over, exactly as a tapped pause of the same stream does.
  /// Returns whether it paused.
  private func isConnectionLossError(_ error: NSError) -> Bool {
    let connectionLossCodes: Set<Int> = [
      NSURLErrorNetworkConnectionLost, NSURLErrorNotConnectedToInternet, NSURLErrorTimedOut,
      NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed,
      NSURLErrorDataNotAllowed, NSURLErrorInternationalRoamingOff, NSURLErrorSecureConnectionFailed,
    ]
    return error.domain == NSURLErrorDomain && connectionLossCodes.contains(error.code)
  }

  private func pauseAfterConnectionLossLocked(taskId: Int, error: NSError) -> Bool {
    // Cancelled while the connection was dropping: the cancel's tombstone wins over the pause.
    if cancelledTaskIds.remove(taskId) != nil {
      return false
    }
    guard isConnectionLossError(error),
      let info = downloadTasks[taskId], let itemId = info.metadata?.itemId
    else {
      return false
    }

    let resumeData = error.userInfo[NSURLSessionDownloadTaskResumeData] as? Data
    let resumeDataFileName = resumeData.flatMap { taskStore.saveResumeData($0, itemId: itemId) }
    pausedDownloads[itemId] = PausedDownloadInfo(
      url: info.url,
      destinationPath: info.destinationPath,
      metadata: info.metadata,
      resumeDataFileName: resumeDataFileName,
      taskId: taskId
    )
    // The pause is committed before the task is forgotten: a termination between the two writes
    // then restores both records (the session task is cancelled, so the pause is the live one)
    // instead of neither.
    taskStore.savePaused(pausedDownloads)
    downloadTasks.removeValue(forKey: taskId)
    resumedFromResumeDataTaskIds.remove(taskId)
    lastProgressTime.removeValue(forKey: taskId)
    persistTasksLocked()

    backgroundDownloaderLog.notice("Task \(taskId) lost its connection; paused")
    cancelLiveActivity(taskId: taskId)
    // `kept` is false when the resume data could not be written: resuming then starts over.
    sendEvent("onDownloadPaused", [
      "taskId": taskId, "itemId": itemId, "reason": "connection",
      "kept": resumeDataFileName != nil
    ])
    finishContinuedProcessingIfIdleLocked()
    return true
  }

  /// Moves a task cancelled by `pauseDownload` into `pausedDownloads`. Runs once the resume data is
  /// produced, which may be before or after the cancellation reaches `handleErrorLocked`.
  private func didPauseLocked(taskId: Int, resumeData: Data?, generation: Int) -> String {
    // Everything was cancelled while this pause was producing its resume data.
    guard generation == pauseGeneration else {
      pausingTaskIds.remove(taskId)
      resumedFromResumeDataTaskIds.remove(taskId)
      return "failed"
    }
    // This download was cancelled while its pause was producing resume data: the cancel wins,
    // and no paused record is saved for a card JS has already taken down.
    if cancelledTaskIds.remove(taskId) != nil {
      pausingTaskIds.remove(taskId)
      downloadTasks.removeValue(forKey: taskId)
      resumedFromResumeDataTaskIds.remove(taskId)
      persistTasksLocked()
      lastProgressTime.removeValue(forKey: taskId)
      processNextInQueueSafelyLocked()
      return "failed"
    }
    guard let info = downloadTasks[taskId],
      let itemId = info.metadata?.itemId
    else {
      // Finished (or failed) before the cancel landed: there is no cancellation to wait for.
      pausingTaskIds.remove(taskId)
      return "failed"
    }

    let resumeDataFileName = resumeData.flatMap {
      taskStore.saveResumeData($0, itemId: itemId)
    }
    pausedDownloads[itemId] = PausedDownloadInfo(
      url: info.url,
      destinationPath: info.destinationPath,
      metadata: info.metadata,
      resumeDataFileName: resumeDataFileName,
      taskId: taskId
    )
    // Committed above, before the task is forgotten (see pauseAfterConnectionLossLocked).
    taskStore.savePaused(pausedDownloads)
    downloadTasks.removeValue(forKey: taskId)
    resumedFromResumeDataTaskIds.remove(taskId)
    lastProgressTime.removeValue(forKey: taskId)
    persistTasksLocked()

    backgroundDownloaderLog.notice(
      "Paused task \(taskId) \(resumeDataFileName == nil ? "without" : "with", privacy: .public) resume data"
    )
    cancelLiveActivity(taskId: taskId)
    finishContinuedProcessingIfIdleLocked()
    return resumeDataFileName == nil ? "discarded" : "kept"
  }

  /// Nothing in here is actually asynchronous — the previous `async` shape existed only so the
  /// completion handlers could spawn it inside detached `Task`s, which added a fourth unsynchronized
  /// execution context. Now it is a plain function that runs where the state lives.
  private func processNextInQueueLocked() throws -> Int {
    guard !downloadQueue.isEmpty else {
      return -1
    }

    // One download at a time
    guard downloadTasks.isEmpty else {
      return -1
    }

    // A paused download holds the queue until it is resumed or cancelled
    guard pausedDownloads.isEmpty else {
      return -1
    }

    let next = downloadQueue.removeFirst()
    queueDidChangeLocked()

    guard URL(string: next.url) != nil else {
      backgroundDownloaderLog.error("Invalid URL in queue; skipping to next")
      return try processNextInQueueLocked()
    }

    return try beginDownloadLocked(
      urlString: next.url,
      destinationPath: next.destinationPath,
      metadata: next.metadata,
      headers: next.headers
    )
  }

  private func processNextInQueueSafelyLocked() {
    do {
      _ = try processNextInQueueLocked()
    } catch {
      backgroundDownloaderLog.error(
        "Failed to start next queued download: \(error.localizedDescription, privacy: .public)"
      )
    }
    // Reached after every completion/error/cancel; ends the keeper when the session drained.
    finishContinuedProcessingIfIdleLocked()
  }

  static func setBackgroundCompletionHandler(_ handler: @escaping () -> Void) {
    BackgroundDownloaderModule.backgroundCompletionHandler = handler
  }

  // MARK: - Live Activity

  // Every entry point is wrapped so the rest of the module stays free of availability and platform
  // checks. All of this compiles away on tvOS, where ActivityKit does not exist. The controller
  // confines its own state to its own queue; calls from here never block.

  /// Called after every queue mutation: persists the queue (so it survives process death) and
  /// pushes the count into the Live Activity controller. The controller keeps its own copy of the
  /// count because reading `downloadQueue.count` from the delegate callbacks (as `updateLiveActivity`
  /// used to) was the hottest cross-thread access in the module.
  private func queueDidChangeLocked() {
    taskStore.saveQueue(downloadQueue)
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.setQueuedCount(downloadQueue.count)
    #endif
  }

  /// The module's activity is the primary download UI on every iOS version. On iOS 26+ the
  /// system's continued-processing pill shows alongside it while the keeper runs — Apple mandates
  /// that UI for background execution and it cannot be suppressed — but the card is the element
  /// that survives everything: when the keeper expires (stop tap, stalled progress), the card is
  /// already live and degrades to the timer projection instead of leaving the lock screen empty.
  private func startLiveActivity(taskId: Int, metadata: DownloadActivityMetadata?) {
    #if os(iOS)
      guard #available(iOS 16.2, *), let metadata else { return }
      DownloadLiveActivityController.shared.start(taskId: taskId, metadata: metadata)
    #endif
  }

  private func updateLiveActivity(taskId: Int, bytesWritten: Int64, totalBytes: Int64) {
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.update(
        taskId: taskId,
        bytesWritten: bytesWritten,
        totalBytes: totalBytes
      )
    #endif
  }

  private func finishLiveActivity(taskId: Int, state: DownloadActivityState) {
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.finish(taskId: taskId, state: state)
    #endif
  }

  private func cancelLiveActivity(taskId: Int) {
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.cancel(taskId: taskId)
    #endif
  }

  private func cancelAllLiveActivities() {
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.cancelAll()
    #endif
  }

  // MARK: - Continued processing (iOS 26+)

  // Keeps the process executing while downloads run, so progress keeps reporting after the user
  // backgrounds the app and the Live Activity shows measured percent instead of a projection.
  // Wrapped like the Live Activity helpers; a no-op before iOS 26 or on older build toolchains.

  private func startContinuedProcessingLocked(metadata: DownloadActivityMetadata?) {
    #if os(iOS) && compiler(>=6.2)
      guard #available(iOS 26.0, *), downloadActivityUIEnabled else { return }
      // Titled as a status ("Downloading" / item name) rather than repeating the activity card's
      // title/subtitle — the pill reads as the system's task control, the card as the content,
      // instead of two identical media cards.
      DownloadContinuedProcessingKeeper.shared.ensureRunning(
        title: metadata?.labels["downloading"] ?? "Downloading",
        subtitle: metadata?.title ?? ""
      )
    #endif
  }

  private func updateContinuedProcessingLocked(
    taskId: Int,
    bytesWritten: Int64,
    totalBytes: Int64
  ) {
    #if os(iOS) && compiler(>=6.2)
      guard #available(iOS 26.0, *) else { return }
      let effectiveTotal =
        totalBytes > 0
        ? totalBytes
        : downloadTasks[taskId]?.metadata?.estimatedTotalBytes ?? 0
      DownloadContinuedProcessingKeeper.shared.updateProgress(
        completedBytes: bytesWritten,
        totalBytes: effectiveTotal
      )
    #endif
  }

  private func finishContinuedProcessingIfIdleLocked() {
    #if os(iOS) && compiler(>=6.2)
      guard #available(iOS 26.0, *) else { return }
      // A queue held behind a pause will not move until the user acts, so it counts as idle.
      guard downloadTasks.isEmpty, downloadQueue.isEmpty || !pausedDownloads.isEmpty else {
        return
      }
      DownloadContinuedProcessingKeeper.shared.finish()
    #endif
  }

  /// Reconnects Live Activities left by a previous process to their restored tasks and clears the
  /// rest — otherwise an app killed mid-download leaves one stranded on the Lock Screen. Keyed on
  /// the persisted task store, not `getAllTasks`, so an activity whose transfer finished while the
  /// app was dead survives long enough for the queued completion callback to flip it.
  private func reconcileLiveActivitiesLocked() {
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.reconcile(
        persistedTasks: downloadTasks.compactMapValues(\.metadata)
      )
    #endif
  }
}
