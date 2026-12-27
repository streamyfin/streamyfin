import Foundation

/// Persists the queue so it survives the app being terminated mid-download.
///
/// This is load-bearing, not an optimization. A background `URLSession` keeps transferring after the
/// app dies; when the transfer finishes iOS relaunches the app and delivers
/// `didFinishDownloadingTo`. With the queue held only in memory that lookup fails, the file is
/// never moved out of its temporary location, and the download is silently lost. A transfer is found
/// again by the name of its attempt, which its session task carries across relaunches.
///
/// Not internally synchronized: `BackgroundDownloaderModule` confines every call to its state
/// queue, which is the single place allowed to touch download state.
final class DownloadTaskStore {
  private static let prefix = "com.fredrikburmester.streamyfin.backgrounddownloader."
  private static let storageKey = prefix + "titles"
  /// The two lists of the versions before, transfers by session task number and what waited behind.
  private static let formerTasksKey = prefix + "tasks"
  private static let formerQueueKey = prefix + "queue"

  /// Entries are never pruned against the live task list on launch: iOS can deliver a queued
  /// `didFinishDownloadingTo` moments after the session is recreated, and such a task is already
  /// absent from `getAllTasks`. Dropping it there would lose the download. An age cap bounds growth
  /// without that race. A title with options is kept whatever its age: it always ends by itself.
  private static let maxEntryAge: TimeInterval = 7 * 24 * 60 * 60

  private struct FormerDownload: Decodable {
    let url: String
    let destinationPath: String?
    let metadata: DownloadActivityMetadata?
    let createdAt: Date
  }

  private let defaults: UserDefaults
  private let documents: URL

  init(defaults: UserDefaults, documents: URL) {
    self.defaults = defaults
    self.documents = documents
  }

  /// - Returns: nil when there is nothing to read, or nothing that can be read. That is not an
  ///   empty queue: the session may still hold transfers of the one that is missing.
  func load(now: Date) -> DownloadQueue? {
    let saved = decode(DownloadQueue.self, Self.storageKey)
    var queue = saved ?? DownloadQueue()
    guard adoptFormerDownloads(into: &queue) || saved != nil else { return nil }
    let cutoff = now.addingTimeInterval(-Self.maxEntryAge)
    queue.restore(documents: documents) { $0.options != nil || $0.createdAt > cutoff }
    return queue
  }

  func save(_ queue: DownloadQueue) {
    guard let data = try? JSONEncoder().encode(queue) else { return }
    defaults.set(data, forKey: Self.storageKey)
  }

  /// A download running or queued while the app updates must not be lost.
  ///
  /// - Returns: whether there were any.
  private func adoptFormerDownloads(into queue: inout DownloadQueue) -> Bool {
    let tasks = decode([String: FormerDownload].self, Self.formerTasksKey) ?? [:]
    let waiting = decode([FormerDownload].self, Self.formerQueueKey) ?? []
    guard !tasks.isEmpty || !waiting.isEmpty else { return false }

    for (number, task) in tasks.sorted(by: { $0.value.createdAt < $1.value.createdAt }) {
      guard let sessionTaskId = Int(number) else { continue }
      queue.adopt(
        url: task.url, destinationPath: task.destinationPath, metadata: task.metadata,
        createdAt: task.createdAt, sessionTaskId: sessionTaskId)
    }
    for download in waiting {
      // Whether it needed the user's own headers was not noted. The app queues it again with them.
      _ = try? queue.enqueue(
        DownloadEntry(
          url: download.url, destinationPath: download.destinationPath,
          metadata: download.metadata, options: nil, needsAppHeaders: false, headers: nil,
          createdAt: download.createdAt))
    }
    // Saved before the old lists go: dying in between must not lose them.
    save(queue)
    defaults.removeObject(forKey: Self.formerTasksKey)
    defaults.removeObject(forKey: Self.formerQueueKey)
    return true
  }

  private func decode<Value: Decodable>(_ type: Value.Type, _ key: String) -> Value? {
    defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(type, from: $0) }
  }
}
