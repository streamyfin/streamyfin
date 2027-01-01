import ExpoModulesCore
import Foundation
import UIKit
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
  @Field var stallAfterMs: Double?

  func toMetadata() -> DownloadActivityMetadata {
    DownloadActivityMetadata(
      itemId: itemId,
      title: title,
      subtitle: subtitle,
      posterFileName: posterFileName,
      estimatedTotalBytes: Int64(max(estimatedTotalBytes, 0)),
      labels: labels,
      stallAfter: stallAfterMs.map { $0 / 1000 }
    )
  }
}

/// `ManagedDownloadOptions` (src/BackgroundDownloader.types.ts).
struct DownloadOptionsRecord: Record {
  @Field var transcoded: Bool = false
  @Field var keptBytes: Double = 0
  @Field var allowMetered: Bool = false
  @Field var retry: DownloadRetryRecord = DownloadRetryRecord()

  func toOptions() -> DownloadOptions {
    DownloadOptions(
      transcoded: transcoded,
      allowMetered: allowMetered,
      retryLimit: retry.limit,
      retryDelays: retry.delaysMs.map { $0 / 1000 },
      retryInterval: retry.intervalMs / 1000
    )
  }
}

struct DownloadRetryRecord: Record {
  @Field var limit: Int = 0
  @Field var delaysMs: [Double] = []
  @Field var intervalMs: Double = 0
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
      of: downloadTask,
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
      "didFinishDownloadingTo delivered for session task \(downloadTask.taskIdentifier)"
    )
    module?.handleFinished(downloadTask, location: location)
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didCompleteWithError error: Error?
  ) {
    guard let error = error as NSError? else { return }
    backgroundDownloaderLog.error(
      "Session task \(task.taskIdentifier) failed: \(error.domain, privacy: .public) code \(error.code)"
    )
    module?.handleError(of: task, error: error)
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
  private var queue = DownloadQueue()
  private var lastProgressTime: [Int: Date] = [:]
  /// The titles whose pause this process is waiting on, with what their transfer left if it ended
  /// by itself meanwhile, empty until then. One left pausing by an earlier process is not here, and
  /// its transfer ends like any other.
  private var pausing: [UUID: Data] = [:]
  /// Until then nothing is saved over the queue on disk, and no transfer is ended for not being
  /// in this one.
  private var isQueueRead = false
  private var isLookingForRoom = false
  private var isLookingForStalls = false
  /// An app that is inactive, under Control Center for one, still is in the foreground.
  private var isInForeground = false
  /// Mirrors the JS `showDownloadLiveActivity` setting. Gates both the module's own activity
  /// (also gated inside the controller) and the continued-processing keeper, whose system UI is
  /// equally lock-screen download UI the user asked to turn off.
  private var downloadActivityUIEnabled = true
  /// Heartbeat throttle for the unified log — proves whether progress callbacks are being
  /// delivered while backgrounded without flooding the log.
  private var lastProgressLogTime = Date.distantPast
  private let documents = FileManager.default
    .urls(for: .documentDirectory, in: .userDomainMask).first!
  private lazy var taskStore = DownloadTaskStore(defaults: Self.defaults(), documents: documents)
  private lazy var resumeData = ResumeDataStore(
    directory: FileManager.default
      .urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
      .appendingPathComponent("download-resume-data", isDirectory: true),
    key: ResumeDataKey.current
  )

  public func definition() -> ModuleDefinition {
    Name("BackgroundDownloader")

    Events(
      "onDownloadProgress",
      "onDownloadComplete",
      "onDownloadError",
      "onDownloadRetrying",
      "onDownloadStarted"
    )

    OnCreate {
      self.stateQueue.sync {
        // Restored before reconnecting to the session, so a download that completed while we were
        // dead can still be moved into place.
        self.readQueueLocked()
        self.resumeData.sweep(now: Date())
        self.initializeSessionLocked()
        self.goOnAfterReadLocked()
      }
      // The events only tell what changes from here on, and iOS also launches the app in the
      // background.
      DispatchQueue.main.async {
        self.noteForeground(UIApplication.shared.applicationState != .background)
      }
    }

    OnAppEntersBackground {
      self.noteForeground(false)
    }

    OnAppBecomesActive {
      // A launch may enter the foreground before the module hears about it.
      self.noteForeground(true)
    }

    OnAppEntersForeground {
      self.noteForeground(true)
      self.stateQueue.async {
        // The app can stay suspended for days without a new launch.
        self.resumeData.sweep(now: Date())
        if self.isQueueRead {
          self.advanceLocked()
        } else {
          // A launch before the phone was first unlocked could not read it.
          self.readQueueLocked()
          self.goOnAfterReadLocked()
        }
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

    Function("rejectLiveActivity") { (itemId: String) in
      #if os(iOS)
        if #available(iOS 16.2, *) {
          DownloadLiveActivityController.shared.reject(itemId: itemId)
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

    /// Outside the queue: it starts now, whatever is running.
    AsyncFunction("startDownload") {
      (urlString: String, destinationPath: String?, metadata: DownloadMetadataRecord?,
        headers: [String: String]?) -> Int in
      try self.stateQueue.sync {
        let id = try self.addLocked(
          urlString: urlString,
          destinationPath: destinationPath,
          metadata: metadata,
          headers: headers,
          options: nil
        )
        if let session = self.session, self.queue[id]?.hasTransfer == false {
          self.startLocked(id, notBefore: nil, in: session)
        }
        self.advanceLocked()
        guard let taskId = self.queue[id]?.taskId else { throw DownloadError.downloadFailed }
        return taskId
      }
    }

    AsyncFunction("enqueueDownload") {
      (urlString: String, destinationPath: String?, metadata: DownloadMetadataRecord?,
        headers: [String: String]?, options: DownloadOptionsRecord?) -> Int in
      try self.stateQueue.sync {
        let id = try self.addLocked(
          urlString: urlString,
          destinationPath: destinationPath,
          metadata: metadata,
          headers: headers,
          options: options
        )
        self.advanceLocked()
        guard let entry = self.queue[id], entry.hasTransfer else { return -1 }
        return entry.taskId ?? -1
      }
    }

    AsyncFunction("pauseDownload") { (taskId: Int) -> Double? in
      await withCheckedContinuation { continuation in
        self.pause(where: { $0.taskId == taskId }) {
          continuation.resume(returning: $0.map(Double.init))
        }
      }
    }

    AsyncFunction("pauseDownloadTo") { (destinationPath: String) -> Double? in
      // A path saved before an app update names a container that has moved since.
      let path = AppContainerPath.current(destinationPath, documents: self.documents)
      return await withCheckedContinuation { continuation in
        self.pause(where: { $0.destinationPath == path }) {
          continuation.resume(returning: $0.map(Double.init))
        }
      }
    }

    AsyncFunction("takeFailedDownloads") { () -> [[String: Any]] in
      self.stateQueue.sync {
        let failures = self.queue.takeFailed()
        if !failures.isEmpty { self.taskStore.save(self.queue) }
        return failures.map { failure in
          var payload: [String: Any] = [
            "destinationPath": failure.destinationPath,
            "failure": failure.failure.payload,
            "keptBytes": failure.keptBytes,
            "failedAt": failure.failedAt.timeIntervalSince1970 * 1000
          ]
          payload["itemId"] = failure.itemId
          return payload
        }
      }
    }

    Function("cancelDownload") { (taskId: Int) in
      self.stateQueue.sync {
        self.cancelLocked { $0.taskId == taskId }
      }
    }

    Function("cancelQueuedDownload") { (url: String) in
      self.stateQueue.sync {
        self.cancelLocked { $0.url == url && $0.reportedState != "running" }
      }
    }

    Function("forgetPausedDownload") { (destinationPath: String) in
      self.stateQueue.sync {
        let path = AppContainerPath.current(destinationPath, documents: self.documents)
        // In the queue, those bytes are what the title resumes from.
        guard !self.queue.entries.contains(where: { $0.destinationPath == path }) else { return }
        self.resumeData.delete(for: AppContainerPath.place(of: path, documents: self.documents))
      }
    }

    Function("cancelAllDownloads") {
      self.cancelAllLiveActivities()
      self.stateQueue.sync {
        // Whatever the queue on disk held, the user wants none of it.
        self.isQueueRead = true
        self.cancelLocked { _ in true }
        self.resumeData.deleteAll()
      }
    }

    AsyncFunction("getActiveDownloads") { () -> [[String: Any]] in
      await withCheckedContinuation { continuation in
        self.activeDownloads { continuation.resume(returning: $0) }
      }
    }
  }

  /// The App Group's, where the versions before kept their downloads. tvOS has no group.
  private static func defaults() -> UserDefaults {
    #if os(iOS)
      if let group = DownloadActivitySharedContainer.appGroupIdentifier,
        let shared = UserDefaults(suiteName: group)
      {
        return shared
      }
    #endif
    return .standard
  }

  private func initializeSessionLocked() {
    let config = URLSessionConfiguration.background(
      withIdentifier: "com.fredrikburmester.streamyfin.backgrounddownloader"
    )
    // Each request says for itself (DownloadRequest.swift).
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

  // MARK: - The queue (stateQueue-confined)

  private static let progressInterval: TimeInterval = 0.5
  private static let progressLogInterval: TimeInterval = 10
  /// How often a title short of space looks for room.
  private static let roomInterval: TimeInterval = 60
  /// How long the session gets, once the queue is read, to report what ended while the app was away.
  private static let lostTransferDelay: TimeInterval = 15
  /// How long a pause that got no bytes waits for the error of its transfer.
  private static let lateErrorDelay: TimeInterval = 0.5

  private func readQueueLocked() {
    guard let saved = taskStore.load(now: Date()) else {
      backgroundDownloaderLog.notice("No download queue to read")
      return
    }
    queue = saved
    isQueueRead = true
    backgroundDownloaderLog.notice("Restored \(saved.entries.count) download(s)")
  }

  private func goOnAfterReadLocked() {
    guard isQueueRead else { return }
    reconcileLiveActivitiesLocked()
    // No-op while a restored transfer is in flight. If it is actually gone (a swipe cancels
    // transfers), the session says so shortly after reconnecting and the queue goes on from there.
    advanceLocked()
    lookForStallsLocked()
    cancelUnknownTransfersLocked()
    // From here and not from the launch: what ended before a late read found no title to end.
    stateQueue.asyncAfter(deadline: .now() + Self.lostTransferDelay) {
      self.lookForLostTransfersLocked()
    }
  }

  private func addLocked(
    urlString: String,
    destinationPath: String?,
    metadata: DownloadMetadataRecord?,
    headers: [String: String]?,
    options: DownloadOptionsRecord?
  ) throws -> UUID {
    guard URL(string: urlString) != nil else { throw DownloadError.invalidURL }
    var entry = DownloadEntry(
      url: urlString,
      destinationPath: destinationPath.map { AppContainerPath.current($0, documents: documents) },
      metadata: metadata?.toMetadata(),
      options: options?.toOptions(),
      needsAppHeaders: DownloadRequest.needsAppHeaders(headers),
      headers: headers,
      createdAt: Date()
    )
    entry.keptBytes = Int64(max(options?.keptBytes ?? 0, 0))
    entry.reachedBytes = entry.keptBytes
    let transfers = queue.entries.filter(\.hasTransfer).count
    let id = try queue.enqueue(entry)
    // From here on the queue on disk is this one.
    isQueueRead = true
    if let known = queue[id], !known.hasTransfer { dropUnusedDataLocked(of: known) }
    // The title had one, for a request that is no longer the right one.
    if queue.entries.filter(\.hasTransfer).count < transfers { cancelUnknownTransfersLocked() }
    return id
  }

  /// Starts whatever can start. Called after everything that happens to a download.
  private func advanceLocked() {
    while let session, let next = queue.nextStart(now: Date(), freeSpace: freeSpace()) {
      startLocked(next.id, notBefore: next.notBefore, in: session)
    }
    queueDidChangeLocked()

    // Nothing tells the app that space was freed.
    guard !isLookingForRoom, queue.entries.contains(where: { $0.roomNeeded != nil }) else { return }
    isLookingForRoom = true
    stateQueue.asyncAfter(deadline: .now() + Self.roomInterval) {
      self.isLookingForRoom = false
      self.advanceLocked()
    }
  }

  /// Called on the main thread, which keeps what it is told in order.
  private func noteForeground(_ isInForeground: Bool) {
    stateQueue.async {
      guard self.isInForeground != isInForeground else { return }
      self.isInForeground = isInForeground
      self.lookForStallsLocked()
    }
  }

  /// A transfer that goes quiet sends no event: only a timer can notice.
  private func lookForStallsLocked() {
    // Ahead of the guard: a timer may still be pending when the app leaves or comes back.
    let next = queue.lookForStalls(now: Date(), inForeground: isInForeground)
    guard !isLookingForStalls, let next else { return }
    isLookingForStalls = true
    stateQueue.asyncAfter(deadline: .now() + next.timeIntervalSinceNow) {
      self.isLookingForStalls = false
      self.lookForStallsLocked()
      self.showTitleLocked()
    }
  }

  private func startLocked(_ id: UUID, notBefore: Date?, in session: URLSession) {
    guard let entry = queue[id] else { return }
    guard
      let request = DownloadRequest.make(
        url: entry.url,
        headers: entry.headers,
        allowMetered: entry.options?.allowMetered ?? true
      )
    else {
      failLocked(id, .other, keptBytes: 0, message: "Invalid URL")
      return
    }

    let task = resumedTask(for: entry, like: request, in: session)
      ?? session.downloadTask(with: request)
    let attempt = UUID().uuidString
    task.taskDescription = attempt
    task.earliestBeginDate = notBefore
    queue.begin(id, attempt: attempt, notBefore: notBefore)
    // Before the transfer starts: iOS may end this process at any time after.
    taskStore.save(queue)
    task.resume()

    let taskId = queue[id]?.taskId ?? -1
    backgroundDownloaderLog.notice(
      "Started download \(taskId) as session task \(task.taskIdentifier), \(self.queue.queuedCount) queued behind it"
    )
    if notBefore == nil { announceStartLocked(id) }
  }

  private func resumedTask(
    for entry: DownloadEntry, like request: URLRequest, in session: URLSession
  ) -> URLSessionDownloadTask? {
    guard entry.options?.transcoded == false, entry.keptBytes > 0,
      let data = resumeData.take(for: resumeName(of: entry))
    else { return nil }
    let task = session.downloadTask(withResumeData: data)
    // The data holds the first request, and it cannot be changed: the token, the proxy headers or
    // the networks allowed may no longer be the ones to use.
    guard let original = task.originalRequest, DownloadRequest.isSame(original, as: request) else {
      task.cancel()
      return nil
    }
    return task
  }

  private func announceStartLocked(_ id: UUID) {
    guard let entry = queue[id], let taskId = entry.taskId else { return }
    startLiveActivity(taskId: taskId, of: entry)
    startContinuedProcessingLocked(metadata: entry.metadata)
    send("onDownloadStarted", about: entry, ["url": entry.url])
  }

  private func send(_ event: String, about entry: DownloadEntry, _ values: [String: Any]) {
    var payload = values
    payload["taskId"] = entry.taskId ?? -1
    payload["itemId"] = entry.metadata?.itemId
    sendEvent(event, payload)
  }

  /// The queue and not the session's list: a title between two tries has no transfer. One without
  /// options is only there for its transfer, and iOS may have ended it without a word.
  private func activeDownloads(completion: @escaping ([[String: Any]]) -> Void) {
    stateQueue.async {
      let expected = self.queue.entries.filter { $0.options == nil && $0.hasTransfer }
      guard let session = self.session, !expected.isEmpty else {
        completion(self.queue.entries.map(Self.payload))
        return
      }
      session.getAllTasks { tasks in
        self.stateQueue.async {
          let found = Set(tasks.compactMap(self.titleId))
          let lost = Set(expected.map(\.id)).subtracting(found)
          completion(self.queue.entries.filter { !lost.contains($0.id) }.map(Self.payload))
        }
      }
    }
  }

  private static func payload(of entry: DownloadEntry) -> [String: Any] {
    let state = entry.reportedState
    var payload: [String: Any] = [
      "taskId": state == "queued" ? -1 : entry.taskId ?? -1,
      "url": entry.url,
      "state": state
    ]
    payload["itemId"] = entry.metadata?.itemId
    payload["destinationPath"] = entry.destinationPath
    return payload
  }

  // MARK: Stopped by the app

  /// Takes the title out of the queue and calls back with the bytes kept, or nil when it is not
  /// there any more.
  private func pause(
    where isPaused: @escaping (DownloadEntry) -> Bool, completion: @escaping (Int64?) -> Void
  ) {
    stateQueue.async {
      if let entry = self.queue.removeWaiting(where: isPaused) {
        self.forgetProgressLocked(of: entry)
        self.advanceLocked()
        completion(entry.keptBytes)
        return
      }
      // Asked twice, the second would find no transfer and give up what the first is getting.
      guard let session = self.session, let id = self.queue.pausing(where: isPaused),
        self.pausing[id] == nil
      else {
        completion(nil)
        return
      }
      self.pausing[id] = Data()
      self.taskStore.save(self.queue)

      func finish(_ data: Data?, afterItsError: Bool = false) {
        self.stateQueue.async {
          // The network went as the user paused: the transfer has nothing to give, and its error,
          // still on its way, has the bytes.
          if data == nil, !afterItsError, self.pausing[id]?.isEmpty == true,
            self.queue[id]?.options?.transcoded == false
          {
            self.stateQueue.asyncAfter(deadline: .now() + Self.lateErrorDelay) {
              finish(nil, afterItsError: true)
            }
            return
          }
          let left = self.pausing.removeValue(forKey: id)
          // Not there any more: the file arrived in the meantime, or the title was cancelled.
          guard let entry = self.queue[id] else {
            completion(nil)
            return
          }
          let keptBytes = self.keepLocked(data ?? left, for: entry)
          self.queue.remove(id)
          self.forgetProgressLocked(of: entry)
          self.advanceLocked()
          // An error that came first may have started another try.
          self.cancelUnknownTransfersLocked()
          completion(keptBytes)
        }
      }
      session.getAllTasks { tasks in
        self.stateQueue.async {
          let task = tasks.first {
            self.queue.id(attempt: $0.taskDescription, sessionTaskId: $0.taskIdentifier) == id
          }
          guard let task = task as? URLSessionDownloadTask else {
            finish(nil)
            return
          }
          task.cancel { finish($0) }
        }
      }
    }
  }

  private func cancelLocked(where isCancelled: (DownloadEntry) -> Bool) {
    let cancelled = queue.entries.filter(isCancelled)
    for entry in cancelled {
      // First, so that nothing the session still says about it is listened to.
      queue.remove(entry.id)
      resumeData.delete(for: resumeName(of: entry))
    }
    advanceLocked()
    for entry in cancelled { forgetProgressLocked(of: entry) }
    cancelUnknownTransfersLocked()
  }

  /// Ends the transfers of titles that left the queue. A process that died before it could do so
  /// leaves them to the next one.
  private func cancelUnknownTransfersLocked() {
    guard isQueueRead else { return }
    session?.getAllTasks { tasks in
      self.stateQueue.async {
        for task in tasks where self.titleId(of: task) == nil { task.cancel() }
      }
    }
  }

  private func forgetProgressLocked(of entry: DownloadEntry) {
    guard let taskId = entry.taskId else { return }
    cancelLiveActivity(taskId: taskId)
    lastProgressTime.removeValue(forKey: taskId)
  }

  // MARK: Reported by the session
  // Called on the URLSession delegate queue; each hops onto stateQueue before touching state.

  private static func refusal(of task: URLSessionTask) -> TransferFailure? {
    (task.response as? HTTPURLResponse).flatMap(TransferFailure.init(refusing:))
  }

  func handleProgress(of task: URLSessionTask, bytesWritten: Int64, totalBytes: Int64) {
    guard Self.refusal(of: task) == nil else { return }
    stateQueue.async {
      guard let id = self.titleId(of: task) else { return }
      let wasDownloading = self.queue[id]?.activityState == .downloading
      if self.queue.progressed(id, received: bytesWritten, expected: totalBytes, now: Date()) {
        self.queueDidChangeLocked()
        self.announceStartLocked(id)
      } else if !wasDownloading {
        // It may take the Live Activity over from one that has stalled. Saved as well: a process
        // that starts later would say of this one that nothing has come in yet.
        self.queueDidChangeLocked()
      }
      self.lookForStallsLocked()
      guard let entry = self.queue[id], let taskId = entry.taskId else { return }

      // Fed every callback, not just the throttled ones — the controller does its own rate limiting
      // and wants the finer samples for its speed average.
      self.updateLiveActivity(taskId: taskId, bytesWritten: bytesWritten, totalBytes: totalBytes)
      self.updateContinuedProcessing(
        metadata: entry.metadata, bytesWritten: bytesWritten, totalBytes: totalBytes)

      let now = Date()
      if now.timeIntervalSince(self.lastProgressLogTime) >= Self.progressLogInterval {
        backgroundDownloaderLog.notice(
          "Progress delivering for download \(taskId): \(bytesWritten) / \(totalBytes) bytes"
        )
        self.lastProgressLogTime = now
      }
      let last = self.lastProgressTime[taskId] ?? .distantPast
      guard now.timeIntervalSince(last) >= Self.progressInterval else { return }
      self.lastProgressTime[taskId] = now
      self.send("onDownloadProgress", about: entry, [
        "bytesWritten": bytesWritten,
        "totalBytes": totalBytes,
        "progress": totalBytes > 0 ? Double(bytesWritten) / Double(totalBytes) : 0
      ])
    }
  }

  func handleFinished(_ task: URLSessionDownloadTask, location: URL) {
    // The temporary file at `location` is only valid until the delegate callback returns, so this
    // hop must be synchronous — the file is moved before control goes back to URLSession. Safe
    // because stateQueue never blocks on the delegate queue in return.
    stateQueue.sync {
      // A transfer that was replaced or given up: its file goes with the callback.
      guard let id = self.titleId(of: task), let entry = self.queue[id] else { return }

      if let refusal = Self.refusal(of: task) {
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        self.failLocked(
          id, refusal, keptBytes: 0,
          message: "Server responded with HTTP \(status) and no file")
        self.advanceLocked()
        return
      }

      do {
        let file = try self.moveIntoPlace(location, for: entry, task: task)
        self.queue.remove(id)
        self.resumeData.delete(for: self.resumeName(of: entry))
        if let taskId = entry.taskId {
          backgroundDownloaderLog.notice("Download \(taskId) completed; file moved into place")
          self.finishLiveActivity(taskId: taskId, state: .completed)
          self.lastProgressTime.removeValue(forKey: taskId)
        }
        self.send("onDownloadComplete", about: entry, ["filePath": file.path, "url": entry.url])
      } catch {
        var failure = TransferFailure.other
        if case .failed(let cause) = TransferEnd(error as NSError, answered: true) {
          failure = cause
        }
        self.failLocked(
          id, failure, keptBytes: 0,
          message: "File operation failed: \(error.localizedDescription)")
      }
      self.advanceLocked()
    }
  }

  func handleError(of task: URLSessionTask, error: NSError) {
    // Synchronous for the same reason as handleFinished: when a transfer fails while the app is
    // backgrounded, the next one must be created before the delegate queue drains and
    // urlSessionDidFinishEvents lets the system re-suspend the process. An async hop here races
    // that suspension.
    stateQueue.sync {
      guard let id = self.titleId(of: task), let entry = self.queue[id] else { return }
      let data = error.userInfo[NSURLSessionDownloadTaskResumeData] as? Data
      if self.pausing[id] != nil {
        // The pause ends the title. It finds no transfer to ask when this error came first.
        self.pausing[id] = data ?? Data()
        return
      }
      let keptBytes = self.keepLocked(data, for: entry)

      switch TransferEnd(error, answered: task.response != nil) {
      case .interrupted where entry.options == nil && error.code != NSURLErrorCancelled:
        // The session is lost, and nothing starts this title again.
        self.failLocked(id, .other, keptBytes: 0, message: error.localizedDescription)
      case .interrupted:
        backgroundDownloaderLog.notice("Session task \(task.taskIdentifier) stopped by the system")
        if self.queue.interrupt(id, keptBytes: keptBytes, now: Date()) == nil {
          self.forgetProgressLocked(of: entry)
        }
      case .failed(let failure):
        self.failLocked(
          id, failure, keptBytes: keptBytes, message: error.localizedDescription)
      }
      self.advanceLocked()
    }
  }

  private func failLocked(
    _ id: UUID, _ failure: TransferFailure, keptBytes: Int64, message: String
  ) {
    switch queue.fail(id, failure, keptBytes: keptBytes, now: Date()) {
    case .retrying(let entry):
      dropUnusedDataLocked(of: entry)
      var values: [String: Any] = ["failure": failure.payload, "keptBytes": entry.keptBytes]
      values["retryAt"] = entry.retryAt.map { $0.timeIntervalSince1970 * 1000 }
      send("onDownloadRetrying", about: entry, values)
    case .failed(let entry):
      dropUnusedDataLocked(of: entry)
      if let taskId = entry.taskId {
        finishLiveActivity(taskId: taskId, state: .failed)
        lastProgressTime.removeValue(forKey: taskId)
      }
      send("onDownloadError", about: entry, [
        "error": message, "failure": failure.payload, "keptBytes": entry.keptBytes
      ])
    case nil:
      break
    }
  }

  private func titleId(of task: URLSessionTask) -> UUID? {
    queue.id(attempt: task.taskDescription, sessionTaskId: task.taskIdentifier)
  }

  /// A transfer the session no longer has and never reported would hold the queue for good. Two
  /// looks in a row, so that one whose end is still on its way is left alone.
  private func lookForLostTransfersLocked(missingBefore: Set<String>? = nil) {
    let expected = queue.entries.filter { $0.hasTransfer && pausing[$0.id] == nil }
    guard let session, !expected.isEmpty else { return }
    session.getAllTasks { tasks in
      self.stateQueue.async {
        let found = Set(tasks.compactMap(self.titleId))
        let missing = expected.filter { !found.contains($0.id) }
        guard !missing.isEmpty else { return }
        guard let missingBefore else {
          self.stateQueue.asyncAfter(deadline: .now() + Self.lostTransferDelay) {
            self.lookForLostTransfersLocked(missingBefore: Set(missing.map(Self.transferName)))
          }
          return
        }
        for entry in missing
        where missingBefore.contains(Self.transferName(of: entry))
          && self.queue[entry.id].map(Self.transferName) == Self.transferName(of: entry)
        {
          backgroundDownloaderLog.error("Transfer of download \(entry.taskId ?? -1) is gone")
          if self.queue.interrupt(entry.id, keptBytes: 0, now: Date()) == nil {
            self.forgetProgressLocked(of: entry)
          }
        }
        self.advanceLocked()
      }
    }
  }

  private static func transferName(of entry: DownloadEntry) -> String {
    entry.attempt ?? "\(entry.unnamedTaskId ?? -1)"
  }

  // MARK: Files

  private func moveIntoPlace(
    _ location: URL, for entry: DownloadEntry, task: URLSessionDownloadTask
  ) throws -> URL {
    let fileManager = FileManager.default
    var destination: URL
    if let destinationPath = entry.destinationPath {
      destination = URL(fileURLWithPath: destinationPath)
    } else {
      let filename = task.response?.suggestedFilename
        ?? task.originalRequest?.url?.lastPathComponent
        ?? "download_\(task.taskIdentifier)"
      destination = documents.appendingPathComponent(filename)
    }

    if fileManager.fileExists(atPath: destination.path) {
      try fileManager.removeItem(at: destination)
    }
    try fileManager.createDirectory(
      at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
    try fileManager.moveItem(at: location, to: destination)

    // Gigabytes the server still has, which would fill the user's iCloud backup.
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? destination.setResourceValues(values)
    return destination
  }

  /// - Returns: the bytes the title can resume from.
  private func keepLocked(_ data: Data?, for entry: DownloadEntry) -> Int64 {
    guard let data, entry.options?.transcoded == false else { return 0 }
    let keptBytes = ResumeDataStore.keptBytes(in: data)
    guard keptBytes > 0, resumeData.save(data, for: resumeName(of: entry)) else { return 0 }
    return keptBytes
  }

  private func dropUnusedDataLocked(of entry: DownloadEntry) {
    guard entry.keptBytes == 0 else { return }
    resumeData.delete(for: resumeName(of: entry))
  }

  private func resumeName(of entry: DownloadEntry) -> String {
    entry.destinationPath.map { AppContainerPath.place(of: $0, documents: documents) } ?? entry.url
  }

  private func freeSpace() -> Int64 {
    var documents = documents
    // A URL remembers the values it once read, and nothing clears them away from the main thread.
    documents.removeAllCachedResourceValues()
    #if os(tvOS)
      let values = try? documents.resourceValues(forKeys: [.volumeAvailableCapacityKey])
      return Int64(values?.volumeAvailableCapacity ?? 0)
    #else
      let values = try? documents.resourceValues(
        forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      return values?.volumeAvailableCapacityForImportantUsage ?? 0
    #endif
  }

  static func setBackgroundCompletionHandler(_ handler: @escaping () -> Void) {
    BackgroundDownloaderModule.backgroundCompletionHandler = handler
  }

  // MARK: - Live Activity

  // Every entry point is wrapped so the rest of the module stays free of availability and platform
  // checks. All of this compiles away on tvOS, where ActivityKit does not exist. The controller
  // confines its own state to its own queue; calls from here never block.

  /// Called after every change to the queue: persists it (so it survives process death) and tells
  /// the Live Activity, what the title it shows waits for included, and the keeper. The controller
  /// keeps its own copy of the count because its updates come from the delegate callbacks.
  private func queueDidChangeLocked() {
    if isQueueRead { taskStore.save(queue) }
    showTitleLocked()
    #if os(iOS) && compiler(>=6.2)
      if #available(iOS 26.0, *), queue.isIdle {
        DownloadContinuedProcessingKeeper.shared.finish()
      }
    #endif
  }

  private func showTitleLocked() {
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.setQueuedCount(queue.queuedCount)
      switch queue.activityUse {
      case .show(let shown):
        guard let taskId = shown.taskId, let metadata = shown.metadata else { return }
        DownloadLiveActivityController.shared.show(
          taskId: taskId, metadata: metadata, saying: queue.activitySnapshot(of: shown))
      case .keep:
        break
      case .close:
        // The title it was kept for may have had no number to cancel it by.
        DownloadLiveActivityController.shared.closeKept()
      }
    #endif
  }

  /// The module's activity is the primary download UI on every iOS version. On iOS 26+ the
  /// system's continued-processing pill shows alongside it while the keeper runs — Apple mandates
  /// that UI for background execution and it cannot be suppressed — but the card is the element
  /// that survives everything: when the keeper expires (stop tap, stalled progress), the card is
  /// already live and degrades to the timer projection instead of leaving the lock screen empty.
  private func startLiveActivity(taskId: Int, of entry: DownloadEntry) {
    #if os(iOS)
      // Two run at once when a long wait ends during another transfer: one of them is shown.
      guard #available(iOS 16.2, *), let metadata = entry.metadata,
        queue.shownTitle?.id == entry.id
      else { return }
      DownloadLiveActivityController.shared.start(
        taskId: taskId, metadata: metadata, saying: queue.activitySnapshot(of: entry))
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

  /// Called once the title has left the queue, like `cancelLiveActivity`: it is not the next one.
  private func finishLiveActivity(taskId: Int, state: DownloadActivityState) {
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.finish(
        taskId: taskId, state: state, hasNext: queue.hasNext)
    #endif
  }

  private func cancelLiveActivity(taskId: Int) {
    #if os(iOS)
      guard #available(iOS 16.2, *) else { return }
      DownloadLiveActivityController.shared.cancel(taskId: taskId, hasNext: queue.hasNext)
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

  private func updateContinuedProcessing(
    metadata: DownloadActivityMetadata?,
    bytesWritten: Int64,
    totalBytes: Int64
  ) {
    #if os(iOS) && compiler(>=6.2)
      guard #available(iOS 26.0, *) else { return }
      DownloadContinuedProcessingKeeper.shared.updateProgress(
        completedBytes: bytesWritten,
        totalBytes: totalBytes > 0 ? totalBytes : metadata?.estimatedTotalBytes ?? 0
      )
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
        persistedTasks: Dictionary(
          queue.entries.compactMap { entry in
            guard let taskId = entry.taskId, let metadata = entry.metadata else { return nil }
            return (taskId, metadata)
          },
          uniquingKeysWith: { first, _ in first }
        )
      )
    #endif
  }
}
