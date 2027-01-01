#if os(iOS)
  import ActivityKit
  import Foundation
  import os

  private let liveActivityLog = Logger(
    subsystem: "com.fredrikburmester.streamyfin",
    category: "LiveActivity"
  )

  /// Owns the download Live Activity end to end.
  ///
  /// Deliberately driven from the `URLSession` delegate rather than from JS. iOS wakes the app in the
  /// background to deliver `didWriteData` batches and always relaunches it for
  /// `handleEventsForBackgroundURLSession` on completion, but the React Native runtime is usually
  /// gone by then — so the terminal "Downloaded" flip is only reliable from native.
  ///
  /// There is at most ONE activity, reused across the whole download queue. iOS only allows
  /// `Activity.request` while the app is foregrounded, and queued downloads start from background
  /// wake-ups — so the activity is created for the first download and then *rebound* to each
  /// subsequent one through `activity.update`, which has no foreground restriction. Ending it and
  /// requesting a fresh one per download would leave every episode after the first without an
  /// activity whenever the app is backgrounded.
  ///
  /// It cannot beat suspension: while iOS has the process suspended no code runs at all and the
  /// transfer continues out-of-process in `nsurlsessiond`. That is why every update carries a
  /// `staleDate`, so the system visibly de-emphasizes numbers that have gone old.
  @available(iOS 16.2, *)
  final class DownloadLiveActivityController {
    static let shared = DownloadLiveActivityController()

    /// ActivityKit budgets updates; the URLSession delegate fires far more often than this.
    private static let minUpdateInterval: TimeInterval = 1.0
    /// Sample window for the speed average. `didWriteData` fires many times a second and the
    /// per-callback byte deltas are far too jittery to divide by — averaging over a full second
    /// keeps the displayed rate readable.
    private static let minSpeedSampleInterval: TimeInterval = 1.0
    /// Low alpha: heavily favour history over the newest sample. Download throughput is spiky, and
    /// a responsive average just renders as a number that will not sit still.
    private static let speedSmoothingAlpha = 0.15
    /// How long a pushed update stays "current" without a completion projection: none yet, or a
    /// transfer that stalled.
    private static let staleInterval: TimeInterval = 5 * 60
    /// Pessimistic haircut on the smoothed speed when projecting the completion time. The
    /// projection drives a bar that advances on its own while the app is suspended, so it must
    /// under-promise: finishing late looks like a slow network, finishing early looks like a lie.
    private static let projectionSpeedFactor = 0.85

    private static func resultEnd(_ state: DownloadActivityState) -> Date {
      Date().addingTimeInterval(state == .failed ? 30 : 15)
    }

    /// The one live activity and the download currently bound to it.
    private struct Tracker {
      var activityId: String
      var taskId: Int
      var metadata: DownloadActivityMetadata
      var said: DownloadActivitySnapshot
      var lastPushedAt: Date
      var lastSampleAt: Date
      var lastBytes: Int64
      var emaSpeed: Double
      /// Until when the result of a title that is over stays, in a card kept for the next one.
      var resultUntil: Date?
    }

    private let queue = DispatchQueue(
      label: "com.fredrikburmester.streamyfin.downloadliveactivity"
    )
    private var tracker: Tracker?
    /// A wait is said once: a former progress that came after it would stay for all of it.
    private let updates = SerialTasks()
    /// The activities asked to end. ActivityKit takes a moment to do it.
    private var endingIds: Set<String> = []
    private var isEnabled = true
    /// The "+N" beside the title. Pushed in by the module whenever its queue changes, instead of
    /// being read out of the module's collections on every progress callback — that read was an
    /// unsynchronized cross-thread access to state owned by another queue.
    private var queuedCount = 0

    private var activitiesAvailable: Bool {
      ActivityAuthorizationInfo().areActivitiesEnabled
    }

    // MARK: - Configuration

    func setEnabled(_ enabled: Bool) {
      queue.async {
        guard self.isEnabled != enabled else { return }
        self.isEnabled = enabled
        if !enabled {
          self.endAllLocked(dismissImmediately: true)
        }
      }
    }

    func setQueuedCount(_ count: Int) {
      queue.async {
        self.queuedCount = count
      }
    }

    // MARK: - Lifecycle

    /// Shows a title that starts. Opens an activity when there is none to take over.
    func start(
      taskId: Int, metadata: DownloadActivityMetadata, saying snapshot: DownloadActivitySnapshot
    ) {
      queue.async {
        self.showLocked(taskId: taskId, metadata: metadata, saying: snapshot, mayOpen: true)
      }
    }

    /// Shows a title in the activity that is there: what it waits for, or that it goes on once the
    /// one shown is over. It never opens one.
    func show(
      taskId: Int, metadata: DownloadActivityMetadata, saying snapshot: DownloadActivitySnapshot
    ) {
      queue.async {
        self.showLocked(taskId: taskId, metadata: metadata, saying: snapshot, mayOpen: false)
      }
    }

    private func showLocked(
      taskId: Int, metadata: DownloadActivityMetadata, saying snapshot: DownloadActivitySnapshot,
      mayOpen: Bool
    ) {
      // Ahead of the push: a title that starts is no longer one of those behind it.
      queuedCount = snapshot.queuedCount
      guard isEnabled else { return }

      let now = Date()
      // No projection: iOS would move the bar by itself, with nothing coming in.
      let content = contentState(
        for: metadata,
        progress: Self.fraction(snapshot.bytes, of: snapshot.total),
        bytesDownloaded: snapshot.bytes,
        totalBytes: snapshot.total,
        speed: 0,
        state: snapshot.state
      )
      let staleDate = snapshot.state.getsOld ? now.addingTimeInterval(Self.staleInterval) : nil

      if var tracker, tracker.taskId == taskId {
        // One that downloads is up to update(), which knows its speed.
        guard snapshot.replaces(tracker.said) else { return }
        tracker.said = snapshot
        tracker.lastBytes = snapshot.bytes
        self.tracker = tracker
        push(activityId: tracker.activityId, state: content, staleDate: staleDate)
        return
      }

      func track(_ activityId: String) {
        tracker = Tracker(
          activityId: activityId,
          taskId: taskId,
          metadata: metadata,
          said: snapshot,
          lastPushedAt: now,
          lastSampleAt: now,
          lastBytes: snapshot.bytes,
          emaSpeed: 0
        )
      }

      // Rebind a live activity if there is one — ours, or any orphan of our type. This is the
      // only path that works from the background, which is where queued downloads start.
      let activities = Activity<DownloadActivityAttributes>.activities
      endingIds.formIntersection(activities.map(\.id))
      let reusableId = DownloadActivityReuse.pick(
        from: activities.map { .init(id: $0.id, isLive: Self.isLive($0)) },
        current: tracker?.activityId,
        ending: endingIds
      )
      if let activityId = reusableId {
        track(activityId)
        push(activityId: activityId, state: content, staleDate: staleDate)
        liveActivityLog.notice("Rebound existing activity to task \(taskId)")
        return
      }

      guard mayOpen else { return }
      guard activitiesAvailable else {
        liveActivityLog.notice("Activities unavailable; not starting one for task \(taskId)")
        return
      }

      do {
        let activity = try Activity.request(
          attributes: DownloadActivityAttributes(labels: metadata.labels),
          content: ActivityContent(state: content, staleDate: staleDate),
          pushType: nil
        )
        track(activity.id)
        liveActivityLog.notice("Requested new activity for task \(taskId)")
      } catch {
        // Most commonly ActivityKit refusing a request from the background with no existing
        // activity to rebind (e.g. the queue was armed while the Lock Screen showed nothing).
        tracker = nil
        liveActivityLog.error(
          "Failed to start activity for task \(taskId): \(error.localizedDescription, privacy: .public)"
        )
      }
    }

    func update(taskId: Int, bytesWritten: Int64, totalBytes: Int64) {
      queue.async {
        guard self.isEnabled, var tracker = self.tracker, tracker.taskId == taskId else { return }

        let now = Date()
        // The first bytes after a wait: shown at once, and the wait does not count in the speed.
        let isFirst = tracker.said.state != .downloading
        if isFirst {
          tracker.said.state = .downloading
          tracker.lastSampleAt = now
          tracker.lastBytes = bytesWritten
          tracker.emaSpeed = 0
        }
        let sampleInterval = now.timeIntervalSince(tracker.lastSampleAt)

        // Speed is computed here rather than reusing the JS calculator in
        // providers/Downloads/hooks/useDownloadSpeedCalculator.ts, because that one only runs while
        // the JS runtime is alive — exactly when we do not need it.
        if sampleInterval >= Self.minSpeedSampleInterval, bytesWritten >= tracker.lastBytes {
          let instantaneous = Double(bytesWritten - tracker.lastBytes) / sampleInterval
          tracker.emaSpeed =
            tracker.emaSpeed == 0
            ? instantaneous
            : Self.speedSmoothingAlpha * instantaneous
              + (1 - Self.speedSmoothingAlpha) * tracker.emaSpeed
          tracker.lastBytes = bytesWritten
          tracker.lastSampleAt = now
        }

        let effectiveTotal =
          totalBytes > 0 ? totalBytes : tracker.metadata.estimatedTotalBytes
        let progress = Self.fraction(bytesWritten, of: effectiveTotal)

        self.tracker = tracker

        guard isFirst || now.timeIntervalSince(tracker.lastPushedAt) >= Self.minUpdateInterval
        else { return }
        tracker.lastPushedAt = now
        self.tracker = tracker

        // Project the completion time so the widget can render a bar and countdown that keep
        // advancing while the app is suspended (the timer-interval primitives are the only ones
        // iOS animates without the app running). Anchored so "now" equals the measured progress;
        // every real update re-anchors, correcting the projection.
        var progressBarStartDate: Date?
        var projectedEndDate: Date?
        let remainingBytes = effectiveTotal - bytesWritten
        if tracker.emaSpeed > 0, effectiveTotal > 0, remainingBytes > 0, progress < 1 {
          let remainingSeconds =
            Double(remainingBytes) / (tracker.emaSpeed * Self.projectionSpeedFactor)
          if remainingSeconds.isFinite, remainingSeconds > 0 {
            let end = now.addingTimeInterval(remainingSeconds)
            let anchoredProgress = min(progress, 0.99)
            let totalSeconds = remainingSeconds / (1 - anchoredProgress)
            progressBarStartDate = end.addingTimeInterval(-totalSeconds)
            projectedEndDate = end
          }
        }

        let state = self.contentState(
          for: tracker.metadata,
          progress: progress,
          bytesDownloaded: bytesWritten,
          totalBytes: effectiveTotal,
          speed: tracker.emaSpeed,
          state: .downloading,
          progressBarStartDate: progressBarStartDate,
          projectedEndDate: projectedEndDate
        )

        // With a projection the content stays "current" until the promise expires: past that, the
        // stale treatment puts the bar back where the download was last seen, as a full one would
        // be a lie. Not before a silence means something, which leaves a short download the time to
        // say that it is over. Without a projection, fall back to the fixed window.
        let staleDate =
          projectedEndDate.map {
            max($0, now.addingTimeInterval(tracker.metadata.stallAfter ?? 0))
          } ?? now.addingTimeInterval(Self.staleInterval)

        self.push(
          activityId: tracker.activityId,
          state: state,
          staleDate: staleDate
        )
      }
    }

    /// - Parameter hasNext: whether another title takes over the activity, now or after a wait.
    func finish(taskId: Int, state finalState: DownloadActivityState, hasNext: Bool) {
      queue.async {
        guard var tracker = self.tracker, tracker.taskId == taskId else { return }

        let content = self.contentState(
          for: tracker.metadata,
          progress: finalState == .completed ? 1 : 0,
          bytesDownloaded: tracker.lastBytes,
          totalBytes: tracker.metadata.estimatedTotalBytes,
          speed: 0,
          state: finalState
        )

        if hasNext {
          tracker.said.state = finalState
          tracker.resultUntil = Self.resultEnd(finalState)
          self.tracker = tracker
          // More downloads are to come and the app may be backgrounded, where a replacement
          // activity could not be requested. Keep this one alive showing the result; the next
          // download's start() rebinds it moments later.
          liveActivityLog.notice(
            "Task \(taskId) finished (\(finalState.rawValue, privacy: .public)); keeping activity for the next one"
          )
          self.push(
            activityId: tracker.activityId,
            state: content,
            staleDate: Date().addingTimeInterval(Self.staleInterval)
          )
        } else {
          liveActivityLog.notice(
            "Task \(taskId) finished (\(finalState.rawValue, privacy: .public)); ending activity"
          )
          self.tracker = nil
          // Leave the result on the Lock Screen briefly before dismissing.
          self.end(
            activityId: tracker.activityId,
            state: content,
            dismissalPolicy: .after(Self.resultEnd(finalState))
          )
        }
      }
    }

    /// Takes back a "Downloaded" that turned out false: native finishes a transfer as completed
    /// before JS has checked the file. iOS ignores updates to an ended activity, so only one kept
    /// for queued downloads can say "failed". An ended one is dismissed instead.
    func reject(itemId: String) {
      queue.async {
        if var tracker = self.tracker, tracker.metadata.itemId == itemId {
          tracker.resultUntil = Self.resultEnd(.failed)
          self.tracker = tracker
          let content = self.contentState(
            for: tracker.metadata,
            progress: 0,
            bytesDownloaded: tracker.lastBytes,
            totalBytes: tracker.metadata.estimatedTotalBytes,
            speed: 0,
            state: .failed
          )
          self.push(
            activityId: tracker.activityId,
            state: content,
            staleDate: Date().addingTimeInterval(Self.staleInterval)
          )
          return
        }

        // The tracked activity is left alone: it has moved on to the next download, even while
        // its content still names this one.
        for activity in Activity<DownloadActivityAttributes>.activities
        where activity.id != self.tracker?.activityId && activity.content.state.itemId == itemId {
          Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
      }
    }

    func cancel(taskId: Int, hasNext: Bool) {
      queue.async {
        guard let tracker = self.tracker, tracker.taskId == taskId else { return }
        // Kept for the next title, same as finish().
        guard !hasNext else { return }
        self.tracker = nil
        self.end(activityId: tracker.activityId, state: nil, dismissalPolicy: .immediate)
      }
    }

    /// Closes the activity kept for a title that will not come. A result it shows stays for as long
    /// as finish() would have left it. One that finish() ended is no longer tracked, and is left alone.
    func closeKept() {
      queue.async {
        guard let tracker = self.tracker else { return }
        self.tracker = nil
        let until = tracker.resultUntil.flatMap { $0 > Date() ? $0 : nil }
        self.end(
          activityId: tracker.activityId, state: nil,
          dismissalPolicy: until.map { .after($0) } ?? .immediate)
      }
    }

    func cancelAll() {
      queue.async {
        self.endAllLocked(dismissImmediately: true)
      }
    }

    /// Re-adopts an activity that survived a process restart and ends any others.
    ///
    /// `tracker` lives only in memory, so after a cold relaunch a surviving activity is unknown
    /// here — and iOS relaunches the app precisely because a background transfer is still
    /// progressing or just finished. Ending it would destroy the Live Activity for the remainder
    /// of the download and, because new activities cannot be requested from the background, for
    /// every queued download after it. The activity is matched back to its restored task via the
    /// itemId it is currently rendering.
    ///
    /// Matching deliberately ignores whether the task is still present in the `URLSession`: a
    /// task that completed while the app was dead is already absent from `getAllTasks`, yet its
    /// `didFinishDownloadingTo` arrives moments later and must find the tracker to flip the
    /// activity to "Downloaded" (the same race `DownloadTaskStore` documents). An adopted activity
    /// whose task truly died is ended by the delegate's failure/cancellation callbacks.
    func reconcile(persistedTasks: [Int: DownloadActivityMetadata]) {
      queue.async {
        for activity in Activity<DownloadActivityAttributes>.activities {
          if self.tracker == nil,
            self.isEnabled,
            Self.isLive(activity),
            let match = persistedTasks.first(where: {
              $0.value.itemId == activity.content.state.itemId
            })
          {
            self.tracker = Tracker(
              activityId: activity.id,
              taskId: match.key,
              metadata: match.value,
              said: DownloadActivitySnapshot(
                state: activity.content.state.state,
                bytes: activity.content.state.bytesDownloaded,
                total: activity.content.state.totalBytes,
                queuedCount: activity.content.state.queuedCount
              ),
              // Backdated so the first post-relaunch progress tick pushes immediately instead of
              // waiting out the update throttle.
              lastPushedAt: .distantPast,
              lastSampleAt: Date(),
              // Seeded from the activity's last rendered state so the first speed sample measures
              // the delta since relaunch, not the whole download so far.
              lastBytes: activity.content.state.bytesDownloaded,
              emaSpeed: 0
            )
            liveActivityLog.notice("Adopted surviving activity for restored task")
          } else if self.tracker?.activityId != activity.id {
            liveActivityLog.notice("Ending orphaned activity from a previous process")
            self.endingIds.insert(activity.id)
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
          }
        }
      }
    }

    // MARK: - ActivityKit plumbing

    private static func fraction(_ bytes: Int64, of total: Int64) -> Double {
      total > 0 ? min(max(Double(bytes) / Double(total), 0), 1) : 0
    }

    private static func isLive(_ activity: Activity<DownloadActivityAttributes>) -> Bool {
      switch activity.activityState {
      case .ended, .dismissed: return false
      default: return true
      }
    }

    private func contentState(
      for metadata: DownloadActivityMetadata,
      progress: Double,
      bytesDownloaded: Int64,
      totalBytes: Int64,
      speed: Double,
      state: DownloadActivityState,
      progressBarStartDate: Date? = nil,
      projectedEndDate: Date? = nil
    ) -> DownloadActivityAttributes.ContentState {
      DownloadActivityAttributes.ContentState(
        itemId: metadata.itemId,
        title: metadata.title,
        subtitle: metadata.subtitle,
        posterFileName: metadata.posterFileName,
        progress: progress,
        bytesDownloaded: bytesDownloaded,
        totalBytes: totalBytes,
        speedBytesPerSec: speed,
        queuedCount: queuedCount,
        state: state,
        progressBarStartDate: progressBarStartDate,
        projectedEndDate: projectedEndDate
      )
    }

    private func endAllLocked(dismissImmediately: Bool) {
      tracker = nil
      // Ends every live activity of our type, orphans included.
      for activity in Activity<DownloadActivityAttributes>.activities {
        endingIds.insert(activity.id)
        Task {
          await activity.end(
            nil,
            dismissalPolicy: dismissImmediately ? .immediate : .default
          )
        }
      }
    }

    private func push(
      activityId: String,
      state: DownloadActivityAttributes.ContentState,
      staleDate: Date?
    ) {
      guard
        let activity = Activity<DownloadActivityAttributes>.activities.first(where: {
          $0.id == activityId
        })
      else { return }

      updates.add {
        await activity.update(ActivityContent(state: state, staleDate: staleDate))
      }
    }

    private func end(
      activityId: String,
      state: DownloadActivityAttributes.ContentState?,
      dismissalPolicy: ActivityUIDismissalPolicy
    ) {
      guard
        let activity = Activity<DownloadActivityAttributes>.activities.first(where: {
          $0.id == activityId
        })
      else { return }

      endingIds.insert(activityId)
      let content = state.map { ActivityContent(state: $0, staleDate: nil) }
      Task {
        await activity.end(content, dismissalPolicy: dismissalPolicy)
      }
    }
  }
#endif
