import Foundation

/// Metadata JS attaches to a download so the Live Activity can render without a JS runtime.
/// All user-visible strings are resolved in JS, so Swift never needs its own translations.
struct DownloadActivityMetadata: Codable {
  var itemId: String
  var title: String
  var subtitle: String
  var posterFileName: String?
  var estimatedTotalBytes: Int64
  var labels: [String: String]
}

struct DownloadTaskInfo: Codable {
  let url: String
  let destinationPath: String?
  var metadata: DownloadActivityMetadata?
  var createdAt: Date = Date()
  /// Custom proxy auth headers. Deliberately left out of `CodingKeys`: these are
  /// credentials, and this store is an unencrypted App Group container. A
  /// background transfer already carries them in its own request, so nothing is
  /// lost by not persisting them.
  var headers: [String: String]?
  /// Whether this task was created from resume data, so a stale-data failure after a relaunch
  /// still restarts fresh instead of erroring the download away. Optional so records saved
  /// before it existed decode as nil.
  var resumedFromResumeData: Bool?

  private enum CodingKeys: String, CodingKey {
    case url, destinationPath, metadata, createdAt, resumedFromResumeData
  }
}

/// A download waiting behind the active one. Persisted alongside the in-flight tasks so a season
/// queued up and then lost to a process death resumes natively on the next launch, without needing
/// the JS runtime at all.
struct QueuedDownloadInfo: Codable {
  let url: String
  let destinationPath: String?
  var metadata: DownloadActivityMetadata?
  var createdAt: Date = Date()
  /// See `DownloadTaskInfo.headers`: not persisted. A queued download restored
  /// after a process death starts without them, so a server behind an access
  /// gateway rejects it and the item has to be re-queued from the app.
  var headers: [String: String]?

  private enum CodingKeys: String, CodingKey {
    case url, destinationPath, metadata, createdAt
  }
}

/// A download the user paused. The partial transfer lives in URLSession's resume data, written to
/// its own file; `resumeDataFileName` is nil when the server could not resume (a transcode, or no
/// range support), and resuming then starts the transfer again from the first byte.
struct PausedDownloadInfo: Codable {
  let url: String
  let destinationPath: String?
  var metadata: DownloadActivityMetadata?
  var resumeDataFileName: String?
  var pausedAt: Date = Date()
  /// The task that was paused. JS may still cancel by it before it hears of a pause native made
  /// itself (connection lost). Absent in records saved before it existed.
  var taskId: Int?
}

/// Persists in-flight task info so it survives the app being terminated mid-download.
///
/// This is load-bearing, not an optimization. A background `URLSession` keeps transferring after the
/// app dies; when the transfer finishes iOS relaunches the app and delivers
/// `didFinishDownloadingTo`. With the task map held only in memory that lookup fails, the file is
/// never moved out of its temporary location, and the download is silently lost. Background-session
/// task identifiers are stable across relaunches, so they are safe to key on.
///
/// Not internally synchronized: `BackgroundDownloaderModule` confines every call to its state
/// queue, which is the single place allowed to touch download state.
final class DownloadTaskStore {
  private static let storageKey = "com.fredrikburmester.streamyfin.backgrounddownloader.tasks"
  private static let queueStorageKey = "com.fredrikburmester.streamyfin.backgrounddownloader.queue"
  private static let pausedStorageKey = "com.fredrikburmester.streamyfin.backgrounddownloader.paused"

  private let defaults: UserDefaults

  init() {
    #if os(iOS)
      if let appGroupIdentifier = DownloadActivitySharedContainer.appGroupIdentifier,
        let suite = UserDefaults(suiteName: appGroupIdentifier)
      {
        defaults = suite
      } else {
        defaults = .standard
      }
    #else
      defaults = .standard
    #endif
  }

  /// Entries are never pruned against the live task list on launch: iOS can deliver a queued
  /// `didFinishDownloadingTo` moments after the session is recreated, and such a task is already
  /// absent from `getAllTasks`. Dropping it there would lose the download. An age cap bounds growth
  /// without that race.
  private static let maxEntryAge: TimeInterval = 7 * 24 * 60 * 60

  func load() -> [Int: DownloadTaskInfo] {
    guard let data = defaults.data(forKey: Self.storageKey),
      let decoded = try? JSONDecoder().decode([String: DownloadTaskInfo].self, from: data)
    else {
      return [:]
    }
    let cutoff = Date().addingTimeInterval(-Self.maxEntryAge)
    return decoded.reduce(into: [Int: DownloadTaskInfo]()) { result, entry in
      if let taskId = Int(entry.key), entry.value.createdAt > cutoff {
        result[taskId] = entry.value
      }
    }
  }

  func save(_ tasks: [Int: DownloadTaskInfo]) {
    let encodable = tasks.reduce(into: [String: DownloadTaskInfo]()) { result, entry in
      result[String(entry.key)] = entry.value
    }
    guard let data = try? JSONEncoder().encode(encodable) else { return }
    defaults.set(data, forKey: Self.storageKey)
  }

  func loadQueue() -> [QueuedDownloadInfo] {
    guard let data = defaults.data(forKey: Self.queueStorageKey),
      let decoded = try? JSONDecoder().decode([QueuedDownloadInfo].self, from: data)
    else {
      return []
    }
    let cutoff = Date().addingTimeInterval(-Self.maxEntryAge)
    return decoded.filter { $0.createdAt > cutoff }
  }

  func saveQueue(_ queue: [QueuedDownloadInfo]) {
    guard let data = try? JSONEncoder().encode(queue) else { return }
    defaults.set(data, forKey: Self.queueStorageKey)
  }

  /// The record itself is not age-capped -- it is the user's pause, and the queue hold behind
  /// it: dropping the record at startup would release the queue before JS restores the card.
  /// Only its resume data expires, for the same practical reason as the task cap: the blob
  /// embeds the original request (credentials included, below) and URLSession's temporary data
  /// does not survive indefinitely, so a weeks-old pause resumes from byte 0 anyway. The
  /// orphan sweep then deletes the unreferenced blob files.
  func loadPaused() -> [String: PausedDownloadInfo] {
    guard let data = defaults.data(forKey: Self.pausedStorageKey),
      let decoded = try? JSONDecoder().decode([String: PausedDownloadInfo].self, from: data)
    else {
      return [:]
    }
    let cutoff = Date().addingTimeInterval(-Self.maxEntryAge)
    return decoded.mapValues { entry in
      var loaded = entry
      // Session task ids are not stable across processes: a restored id could name an
      // unrelated task of the new session, and a cancel by it would drop this pause.
      loaded.taskId = nil
      guard entry.pausedAt <= cutoff, entry.resumeDataFileName != nil else { return loaded }
      loaded.resumeDataFileName = nil
      return loaded
    }
  }

  func savePaused(_ paused: [String: PausedDownloadInfo]) {
    guard let data = try? JSONEncoder().encode(paused) else { return }
    defaults.set(data, forKey: Self.pausedStorageKey)
  }

  // Resume data embeds the original request, custom proxy auth headers included, so it stays in the
  // app's own Application Support rather than the App Group container the rest of this store uses.
  // Only the file name is stored: the container path changes when the app updates.
  private static var resumeDataDirectory: URL? {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
      .appendingPathComponent("BackgroundDownloaderResumeData", isDirectory: true)
  }

  /// Returns the file name the data was written under, or nil when it could not be written.
  func saveResumeData(_ data: Data, itemId: String) -> String? {
    guard let directory = Self.resumeDataDirectory else { return nil }
    let fileName = "\(itemId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? UUID().uuidString).resumedata"
    do {
      // The blob embeds the original request, proxy auth headers included. File protection until
      // first user authentication keeps it encrypted at rest before the first unlock but writable
      // in the locked-device background wakes where pauses are produced -- complete protection
      // would make those writes fail and degrade every background pause to a restart. Excluding
      // the directory from backups keeps it out of an unencrypted backup either way.
      try FileManager.default.createDirectory(
        at: directory, withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      var excluded = directory
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      // Propagated, not swallowed: a blob that could not be excluded from backups must not be
      // written at all -- the caller then takes the restart-from-zero path (kept=false).
      try excluded.setResourceValues(values)
      try data.write(
        to: directory.appendingPathComponent(fileName),
        options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return fileName
    } catch {
      return nil
    }
  }

  /// Deletes resume-data files no loaded paused record references. A process death between
  /// writing a blob and saving its record, a container move at app update, and a JS-side record
  /// drop that never reached native all strand files here otherwise — each holding credentials
  /// (above) with nothing left to resume from.
  func sweepResumeData(referencedFileNames: Set<String>) {
    guard let directory = Self.resumeDataDirectory,
      let files = try? FileManager.default.contentsOfDirectory(atPath: directory.path)
    else { return }
    for file in files where !referencedFileNames.contains(file) {
      try? FileManager.default.removeItem(at: directory.appendingPathComponent(file))
    }
  }

  /// Reads the resume data and deletes its file: resume data is single use.
  func takeResumeData(fileName: String) -> Data? {
    guard let url = Self.resumeDataDirectory?.appendingPathComponent(fileName) else { return nil }
    let data = try? Data(contentsOf: url)
    try? FileManager.default.removeItem(at: url)
    return data
  }

  func deleteResumeData(fileName: String) {
    guard let url = Self.resumeDataDirectory?.appendingPathComponent(fileName) else { return }
    try? FileManager.default.removeItem(at: url)
  }
}
