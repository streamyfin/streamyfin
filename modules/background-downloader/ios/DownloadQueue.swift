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
  /// Seconds without a byte before a transfer is said to be stalled. Optional, to read a queue saved
  /// before it was given.
  var stallAfter: TimeInterval?
}

/// `ManagedDownloadOptions` (src/BackgroundDownloader.types.ts), without what iOS has no use for:
/// a background session waits for the network by itself and resumes there, so a lost network never
/// shows as a failure to forgive.
struct DownloadOptions: Codable, Equatable {
  /// The server converts the file: such a transfer starts over each time.
  var transcoded: Bool
  var allowMetered: Bool
  var retryLimit: Int
  var retryDelays: [TimeInterval]
  var retryInterval: TimeInterval
}

/// A download that failed for good, kept for an app that was not there to hear it. The address
/// is left out: it holds the user's token.
struct FailedDownload: Codable, Equatable {
  let itemId: String?
  let destinationPath: String
  let failure: TransferFailure
  let keptBytes: Int64
  let failedAt: Date
}

/// Two items can end up with one file name, and their bytes would mix.
struct DestinationInUse: LocalizedError {
  var errorDescription: String? { "Another download is already using this file" }
}

/// One title of the queue, from the moment it is asked for until it is there or given up.
struct DownloadEntry: Codable {
  enum State: String, Codable {
    case queued, running, waiting
    /// Still running for iOS, until it hands over what the title can resume from.
    case pausing
  }

  let id: UUID
  var url: String
  var destinationPath: String?
  var metadata: DownloadActivityMetadata?
  /// Without them the first failure is final, and a swipe forgets the title.
  var options: DownloadOptions?
  /// Whether the request needs the user's own headers, for a server behind an access gateway.
  var needsAppHeaders: Bool
  /// Those headers. They are credentials and this queue is saved unencrypted, so they stay out of
  /// `CodingKeys` and go with the process.
  var headers: [String: String]?
  let createdAt: Date

  fileprivate(set) var state = State.queued
  /// The number JS knows the title by. It outlives the tries, which each have a new number in the
  /// session.
  fileprivate(set) var taskId: Int?
  /// The transfer to listen to, by the name its session task carries.
  fileprivate(set) var attempt: String?
  /// The transfer to listen to when it was started by a version that did not name them.
  fileprivate(set) var unnamedTaskId: Int?

  var keptBytes: Int64 = 0
  /// The furthest the title ever got. Past it, the failures are no longer in a row.
  var reachedBytes: Int64 = 0
  fileprivate(set) var attempts = 0
  fileprivate(set) var tries = 0
  fileprivate(set) var retryAt: Date?
  /// The free space to wait for, after the disk was full, and not before `retryAt`.
  fileprivate(set) var roomNeeded: Int64?
  /// The server did not answer, or cut the transfer, and nothing has come in since. Optional, to
  /// read a queue saved before this was noted.
  fileprivate var waitsForServer: Bool?
  fileprivate(set) var restarted = false
  /// Times iOS stopped the title since a byte last came in.
  fileprivate var interruptions = 0
  fileprivate var receivedBytes: Int64 = 0
  fileprivate var expectedBytes: Int64 = 0
  /// Since when nothing has come in, as far as the app saw in the foreground, and whether that is too
  /// long ago. Not saved: a new process has seen nothing yet.
  fileprivate var quietSince: Date?
  fileprivate var isStalled = false

  private enum CodingKeys: String, CodingKey {
    case id, url, destinationPath, metadata, options, needsAppHeaders, createdAt, state, taskId,
      attempt, unnamedTaskId, keptBytes, reachedBytes, attempts, tries, retryAt, roomNeeded,
      waitsForServer, restarted, interruptions, receivedBytes, expectedBytes
  }

  init(
    url: String, destinationPath: String?, metadata: DownloadActivityMetadata?,
    options: DownloadOptions?, needsAppHeaders: Bool, headers: [String: String]?, createdAt: Date
  ) {
    id = UUID()
    self.url = url
    self.destinationPath = destinationPath
    self.metadata = metadata
    self.options = options
    self.needsAppHeaders = needsAppHeaders
    self.headers = headers
    self.createdAt = createdAt
  }

  /// `ActiveDownload.state` in JS. A title that waits for the app's headers is one JS has to queue
  /// again, whatever it was doing before.
  var reportedState: String {
    switch state {
    case .running, .pausing: return "running"
    case .waiting: return hasTransfer || isReady ? "waiting" : "queued"
    case .queued: return "queued"
    }
  }

  /// What the Live Activity says of the title.
  var activityState: DownloadActivityState {
    if roomNeeded != nil { return .noSpace }
    if waitsForServer == true { return .waitingServer }
    // iOS can hold a transfer for minutes, and does not say so: only a byte proves that it runs.
    // The one place that decides it.
    guard isRunning, receivedBytes > 0 else { return .queued }
    return isStalled ? .stalled : .downloading
  }
  /// Where its bar stands: what is kept, during a wait for another try.
  var activityBytes: Int64 {
    [.downloading, .stalled].contains(activityState) ? receivedBytes : keptBytes
  }
  /// 0 when nothing tells the size.
  var activityTotal: Int64 {
    expectedBytes > 0 ? expectedBytes : metadata?.estimatedTotalBytes ?? 0
  }

  var hasTransfer: Bool { attempt != nil || unnamedTaskId != nil }

  fileprivate var isRunning: Bool { state == .running || state == .pausing }

  fileprivate var isReady: Bool { !needsAppHeaders || headers != nil }

  /// Between two quick tries, or short of space, a title keeps its turn: the next one would meet
  /// the same server or the same full disk.
  fileprivate var keepsItsTurn: Bool {
    roomNeeded != nil || tries <= (options?.retryDelays.count ?? 0)
  }

  fileprivate mutating func forgetTransfer() {
    attempt = nil
    unnamedTaskId = nil
    retryAt = nil
    roomNeeded = nil
    quietSince = nil
    isStalled = false
  }

  /// Whether the transfer made for this title is no longer the one it is asked with. Headers that
  /// went with the process are taken for the same: the transfer still has them.
  fileprivate func isOutdated(by entry: DownloadEntry) -> Bool {
    url != entry.url || options?.allowMetered != entry.options?.allowMetered
      || needsAppHeaders != entry.needsAppHeaders
      || (isReady
        && DownloadRequest.appHeaders(headers) != DownloadRequest.appHeaders(entry.headers))
  }
}

/// The downloads of the app and what each does next. No session and no clock in here: the module
/// tells it what happened and starts what it says.
///
/// The rules are those of the engine (providers/Downloads/engine), for the one lane iOS keeps
/// going with the app closed.
struct DownloadQueue: Codable {
  enum Outcome {
    /// The title is still in the queue and starts again by itself.
    case retrying(DownloadEntry)
    /// It is no longer in the queue.
    case failed(DownloadEntry)
  }

  /// Free space to leave on top of what a title still needs.
  static let spareRoom: Int64 = 200_000_000

  private(set) var entries: [DownloadEntry] = []
  private var failures: [FailedDownload] = []
  private var nextTaskId = 1

  subscript(id: UUID) -> DownloadEntry? { entries.first { $0.id == id } }

  /// The titles that start by themselves after this one.
  var queuedCount: Int { entries.filter { $0.state == .queued && $0.isReady }.count }

  /// The title the Live Activity is about: the one that gets its bytes, else one that runs, else the
  /// first that waits, else one that only the app can start again. A music track is a transfer like
  /// another, but nothing shows it.
  var shownTitle: DownloadEntry? {
    let shown = entries.filter { $0.metadata != nil }
    let waiting = shown.filter { $0.state == .waiting }
    return shown.first { $0.activityState == .downloading } ?? shown.first(where: \.isRunning)
      ?? waiting.first(where: \.hasTransfer)
      ?? waiting.first(where: \.isReady) ?? shown.first { $0.taskId != nil }
  }

  func activitySnapshot(of entry: DownloadEntry) -> DownloadActivitySnapshot {
    DownloadActivitySnapshot(
      state: entry.activityState, bytes: entry.activityBytes, total: entry.activityTotal,
      queuedCount: queuedCount)
  }

  /// What the Live Activity is for, as the queue stands.
  enum ActivityUse {
    case show(DownloadEntry)
    /// Nothing to say yet, but a title in line takes it over.
    case keep
    /// No title is left for it, whatever else still runs.
    case close
  }

  var activityUse: ActivityUse {
    if let shownTitle { return .show(shownTitle) }
    let isInLine = entries.contains { $0.metadata != nil && $0.state == .queued && $0.isReady }
    return isInLine ? .keep : .close
  }

  /// Whether another title takes the Live Activity over from one that left the queue, now or after
  /// a wait: with the app closed, iOS does not let another one start.
  var hasNext: Bool {
    if case .close = activityUse { return false }
    return true
  }

  /// Nothing is moving, and nothing will without the app, room on the disk or a server that has
  /// been away for a while.
  var isIdle: Bool {
    let isFull = entries.contains { $0.roomNeeded != nil && $0.isReady }
    return !entries.contains { entry in
      switch entry.state {
      case .running, .pausing: return true
      case .queued: return entry.isReady && !isFull
      case .waiting:
        return entry.roomNeeded == nil && entry.keepsItsTurn && (entry.hasTransfer || entry.isReady)
      }
    }
  }

  // MARK: - Asked by the app

  /// Adds a title, or refreshes the one that already waits under the same destination: it keeps
  /// its place. One that runs is left alone, and so is a next try already handed to iOS, unless
  /// its request has changed: the module then has a transfer to cancel.
  @discardableResult
  mutating func enqueue(_ entry: DownloadEntry) throws -> UUID {
    let known = entries.firstIndex {
      $0.destinationPath == entry.destinationPath
        && (entry.destinationPath != nil || $0.url == entry.url)
    }
    if let known, let knownItem = entries[known].metadata?.itemId, let item = entry.metadata?.itemId,
      knownItem != item
    {
      throw DestinationInUse()
    }
    failures.removeAll { $0.destinationPath == entry.destinationPath }
    guard let known else {
      entries.append(entry)
      return entry.id
    }
    if entries[known].state == .waiting, entries[known].hasTransfer {
      if entries[known].isOutdated(by: entry) {
        // What it had kept went to the transfer, and belongs to the former request.
        entries[known].forgetTransfer()
        entries[known].waitsForServer = nil
        entries[known].state = .queued
        entries[known].keptBytes = 0
        entries[known].reachedBytes = 0
      } else {
        entries[known].headers = entry.headers
      }
    }
    if !entries[known].hasTransfer {
      entries[known].url = entry.url
      entries[known].metadata = entry.metadata
      entries[known].options = entry.options
      entries[known].needsAppHeaders = entry.needsAppHeaders
      entries[known].headers = entry.headers
      entries[known].keptBytes = min(entries[known].keptBytes, entry.keptBytes)
      // The app may just have made room.
      if entries[known].roomNeeded != nil {
        entries[known].roomNeeded = nil
        entries[known].retryAt = nil
        entries[known].state = .queued
      }
    }
    return entries[known].id
  }

  /// Takes over a transfer an earlier version of the app started, known by its number only. One
  /// already taken over is left alone.
  mutating func adopt(
    url: String, destinationPath: String?, metadata: DownloadActivityMetadata?, createdAt: Date,
    sessionTaskId: Int
  ) {
    guard id(attempt: nil, sessionTaskId: sessionTaskId) == nil else { return }
    var entry = DownloadEntry(
      url: url, destinationPath: destinationPath, metadata: metadata, options: nil,
      needsAppHeaders: false, headers: nil, createdAt: createdAt)
    entry.state = .running
    entry.taskId = sessionTaskId
    entry.unnamedTaskId = sessionTaskId
    entries.append(entry)
    nextTaskId = max(nextTaskId, sessionTaskId + 1)
  }

  /// - Returns: the title, unless it has no transfer to pause.
  mutating func pausing(where isPaused: (DownloadEntry) -> Bool) -> UUID? {
    guard let index = entries.firstIndex(where: isPaused), entries[index].hasTransfer
    else { return nil }
    entries[index].state = .pausing
    return entries[index].id
  }

  /// Takes out a title in line or between two tries, with no transfer to ask for its bytes.
  mutating func removeWaiting(where isPaused: (DownloadEntry) -> Bool) -> DownloadEntry? {
    entries.firstIndex { isPaused($0) && !$0.hasTransfer }.map { entries.remove(at: $0) }
  }

  @discardableResult
  mutating func remove(_ id: UUID) -> DownloadEntry? {
    entries.firstIndex { $0.id == id }.map { entries.remove(at: $0) }
  }

  mutating func removeAll() {
    entries.removeAll()
  }

  /// Readies a queue read from disk: drops what is not worth keeping, and follows the container an
  /// app update may have moved.
  mutating func restore(documents: URL, keeping isKept: (DownloadEntry) -> Bool) {
    entries.removeAll { !isKept($0) }
    for index in entries.indices {
      entries[index].destinationPath = entries[index].destinationPath.map {
        AppContainerPath.current($0, documents: documents)
      }
    }
  }

  mutating func takeFailed() -> [FailedDownload] {
    defer { failures.removeAll() }
    return failures
  }

  // MARK: - What starts

  /// The title to hand to the session now, with the date before which it must not start.
  func nextStart(now: Date, freeSpace: Int64) -> (id: UUID, notBefore: Date?)? {
    let holdsTheLane = entries.contains { entry in
      switch entry.state {
      case .running, .pausing: return true
      case .waiting: return entry.hasTransfer && entry.keepsItsTurn
      case .queued: return false
      }
    }
    if holdsTheLane { return nil }

    let ready = entries.filter { $0.isReady && !$0.hasTransfer }
    let waiting = ready.filter { $0.state == .waiting }
    func afterItsWait(_ entry: DownloadEntry) -> (id: UUID, notBefore: Date?) {
      guard let retryAt = entry.retryAt, retryAt > now,
        // No wait is longer than the interval, unless the clock went back since.
        retryAt.timeIntervalSince(now) <= entry.options?.retryInterval ?? 0
      else { return (entry.id, nil) }
      return (entry.id, retryAt)
    }

    if let next = waiting.first(where: { $0.roomNeeded == nil && $0.keepsItsTurn }) {
      return afterItsWait(next)
    }
    let shortOfRoom = waiting.filter { $0.roomNeeded != nil }
    if !shortOfRoom.isEmpty {
      return shortOfRoom.first { $0.roomNeeded! <= freeSpace }.map(afterItsWait)
    }
    if let next = ready.first(where: { $0.state == .queued }) { return (next.id, nil) }
    return waiting.min { ($0.retryAt ?? now) < ($1.retryAt ?? now) }.map(afterItsWait)
  }

  /// Notes the transfer made for a title. With a date it still waits: iOS starts it then, with
  /// the app closed as well.
  mutating func begin(_ id: UUID, attempt: String, notBefore: Date?) {
    update(id) { entry in
      entry.forgetTransfer()
      entry.attempt = attempt
      entry.retryAt = notBefore
      entry.state = notBefore == nil ? .running : .waiting
      entry.receivedBytes = 0
    }
    guard let index = entries.firstIndex(where: { $0.id == id }), entries[index].taskId == nil
    else { return }
    entries[index].taskId = nextTaskId
    nextTaskId += 1
  }

  // MARK: - What happened

  /// The title a session event is about, or nil for a transfer that was replaced or given up: a
  /// late error must not reach the try that came after it.
  func id(attempt: String?, sessionTaskId: Int) -> UUID? {
    entries.first {
      if let attempt { return $0.attempt == attempt }
      return $0.unnamedTaskId == sessionTaskId
    }?.id
  }

  /// - Returns: whether these are the first bytes of a transfer that had to wait.
  mutating func progressed(_ id: UUID, received: Int64, expected: Int64, now: Date) -> Bool {
    var started = false
    update(id) { entry in
      entry.receivedBytes = received
      entry.expectedBytes = expected
      entry.interruptions = 0
      entry.waitsForServer = nil
      entry.quietSince = now
      entry.isStalled = false
      guard entry.state == .waiting else { return }
      entry.state = .running
      entry.retryAt = nil
      started = true
    }
    return started
  }

  /// Notes the transfers that went quiet. When the server goes away iOS tries again by itself, for
  /// as long as it takes, and does not tell the app.
  ///
  /// - Parameter inForeground: in the background a silence proves nothing. iOS stops reporting what
  ///   comes in seconds after the phone is locked, even to an app that still runs. So a real stall is
  ///   not told there either, phone locked or not, and the silence counts from the return. What was
  ///   said before stays until a byte comes in.
  /// - Returns: when to look again, nil when nothing is left that can go quiet.
  mutating func lookForStalls(now: Date, inForeground: Bool) -> Date? {
    var next: Date?
    for index in entries.indices {
      guard entries[index].activityState == .downloading,
        let limit = entries[index].metadata?.stallAfter
      else { continue }
      guard inForeground else {
        entries[index].quietSince = nil
        continue
      }
      // It is after now when the clock went back.
      let since = min(entries[index].quietSince ?? now, now)
      entries[index].quietSince = since
      let stallsAt = since.addingTimeInterval(limit)
      if stallsAt <= now {
        entries[index].isStalled = true
      } else {
        next = min(next ?? stallsAt, stallsAt)
      }
    }
    return next
  }

  /// iOS stopped the transfer and nobody asked for it. The title keeps its place and starts again,
  /// at once unless iOS stopped it before it got anything the last time too.
  ///
  /// - Returns: the title when it does, nil when it is gone: it has no options, or the user was
  ///   pausing it.
  mutating func interrupt(_ id: UUID, keptBytes: Int64, now: Date) -> DownloadEntry? {
    guard let entry = self[id], entry.options != nil, entry.state != .pausing else {
      remove(id)
      return nil
    }
    update(id) { entry in
      entry.forgetTransfer()
      entry.note(keptBytes: keptBytes)
      entry.waitsForServer = nil
      entry.interruptions += 1
      if entry.interruptions == 1 { entry.state = .queued } else { entry.wait(from: now) }
    }
    return self[id]
  }

  mutating func fail(
    _ id: UUID, _ failure: TransferFailure, keptBytes: Int64, now: Date
  ) -> Outcome? {
    guard let before = self[id] else { return nil }
    guard let options = before.options else {
      remove(id)
      return .failed(before)
    }

    // iOS drops what it had when a resume is answered with an error.
    var kept = keptBytes
    if case .http = failure { kept = 0 }
    update(id) { entry in
      entry.forgetTransfer()
      entry.note(keptBytes: kept)
      entry.waitsForServer = nil
    }

    let rule = FailureRule(failure)
    switch rule {
    case .wait, .count:
      if rule == .count, self[id]!.attempts >= options.retryLimit { break }
      update(id) { entry in
        entry.wait(from: now)
        entry.waitsForServer = true
        if rule == .count { entry.attempts += 1 }
      }
      return .retrying(self[id]!)
    case .space:
      update(id) { entry in
        let total = max(entry.expectedBytes, entry.metadata?.estimatedTotalBytes ?? 0)
        // What was received did not fit, however small the file was thought to be.
        let missing = max(total, entry.receivedBytes) - entry.keptBytes
        entry.state = .waiting
        entry.roomNeeded = missing + Self.spareRoom
        // The free space counts what iOS could purge, which it may not do: a title that fits and
        // fails all the same would start over without end.
        entry.retryAt = now.addingTimeInterval(options.retryInterval)
      }
      return .retrying(self[id]!)
    case .restart where !before.restarted:
      update(id) { entry in
        entry.state = .queued
        entry.keptBytes = 0
        entry.reachedBytes = 0
        entry.attempts = 0
        entry.tries = 0
        entry.restarted = true
      }
      return .retrying(self[id]!)
    case .restart, .fail:
      break
    }

    let entry = remove(id)!
    if let destinationPath = entry.destinationPath {
      failures.append(
        FailedDownload(
          itemId: entry.metadata?.itemId, destinationPath: destinationPath, failure: failure,
          keptBytes: entry.keptBytes, failedAt: now))
    }
    return .failed(entry)
  }

  private mutating func update(_ id: UUID, _ change: (inout DownloadEntry) -> Void) {
    guard let index = entries.firstIndex(where: { $0.id == id }) else { return }
    change(&entries[index])
  }
}

extension DownloadEntry {
  fileprivate mutating func wait(from now: Date) {
    guard let options else { return }
    let delays = options.retryDelays
    state = .waiting
    retryAt = now.addingTimeInterval(tries < delays.count ? delays[tries] : options.retryInterval)
    tries += 1
  }

  /// Notes where the transfer stopped. New ground clears the failures: they are not in a row.
  fileprivate mutating func note(keptBytes: Int64) {
    self.keptBytes = options?.transcoded == true ? 0 : keptBytes
    guard self.keptBytes > reachedBytes else { return }
    reachedBytes = self.keptBytes
    attempts = 0
    tries = 0
  }
}

/// What a failure calls for: `failureRule` in providers/Downloads/engine/retryPolicy.ts. A refused
/// address is final here, only the app can build another.
private enum FailureRule {
  case wait, count, space, restart, fail

  /// The answers that change by themselves, then those of a proxy whose server did not answer
  /// (`GATEWAY_STATUSES` in utils/errors.ts).
  private static let tryLater: Set<Int> = [408, 425, 429]
  private static let gateway: Set<Int> = [
    421, 444, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530,
  ]

  init(_ failure: TransferFailure) {
    switch failure {
    case .unreachable: self = .wait
    case .cut: self = .count
    case .noSpace: self = .space
    case .other: self = .fail
    case .http(416): self = .restart
    case .http(let status) where Self.tryLater.contains(status) || Self.gateway.contains(status):
      self = .wait
    // A success is a web page in place of the file: gone once the user signed in to the network.
    case .http(200...299): self = .count
    case .http(let status): self = status >= 500 ? .count : .fail
    }
  }
}
