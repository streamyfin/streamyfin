package expo.modules.backgrounddownloader

import java.io.File

/** One try at one file, see [FileTransfer]. */
internal interface Transfer {
  /** Blocks until it is over. */
  fun run(): TransferResult

  fun stop()
}

/** A header that OkHttp refuses, for one, throws. What runs the transfers must not stop on it. */
internal fun Transfer.runGuarded(): TransferResult = try {
  run()
} catch (e: RuntimeException) {
  TransferResult.Failed(TransferFailure.OTHER, 0, "Download failed: ${e.javaClass.simpleName}")
}

/** What the queue needs from what keeps it alive. Called under the queue's lock. */
internal interface QueueHost {
  fun now(): Long

  /** Runs [transfer] on a thread of its own. */
  fun execute(transfer: () -> Unit)

  /** Calls [DownloadQueue.advance] then. Replaces the last request, null for none. */
  fun wakeAt(instant: Long?)

  fun freeBytes(path: String): Long

  fun nextTaskId(): Int

  /**
   * What is about to run, before it does, and after each change. Null while the queue must wait.
   */
  fun onStatus(status: QueueStatus): QueuePermission?

  /**
   * The permission with which what runs may go on after all, asked as
   * [DownloadQueue.interruptRevoked] would stop it. Null when it may not.
   */
  fun mayGoOn(status: QueueStatus): QueuePermission?
}

internal data class QueueStatus(
  /** Whether a download gets further without the app: the process is worth keeping. */
  val goesOnAlone: Boolean = false,
  /** Whether the device must not sleep. */
  val needsAwake: Boolean = false,
  /** Whether one of those downloads may use mobile data. Means nothing without any. */
  val allowsMetered: Boolean = true,
  val network: NetworkAccess = NetworkAccess.UNMETERED,
  /** Whether it is time to let the system say when to look again, see [QueueRules.isLongWait]. */
  val isLongWait: Boolean = false,
  /** The download to show, the one that runs or else the first that will. */
  val shown: Shown? = null
) {
  data class Shown(
    val details: DownloadDetails,
    val state: QueueState,
    val bytesWritten: Long,
    val totalBytes: Long
  )
}

/** Called under the queue's lock, so in the order things happened. */
internal interface QueueListener {
  /** The first byte of each try. */
  fun onStarted(taskId: Int, download: QueuedDownload)
  fun onProgress(taskId: Int, download: QueuedDownload, bytesWritten: Long, totalBytes: Long)
  fun onCompleted(taskId: Int, download: QueuedDownload)
  fun onRetrying(taskId: Int, download: QueuedDownload, failure: TransferFailure)
  fun onFailed(
    taskId: Int,
    download: QueuedDownload,
    failure: TransferFailure,
    keptBytes: Long,
    message: String
  )
}

/** A download of the queue as the app sees it. */
internal data class ActiveDownload(
  val taskId: Int,
  /** Empty when it can no longer be read back: the app has to ask for the download again. */
  val url: String,
  val itemId: String?,
  val destinationPath: String,
  val state: String
)

/**
 * The downloads that the app asked for, one transfer at a time, kept on disk. One per process. It
 * knows nothing of Android: [host] keeps it alive, [listener] is the app when it is there.
 *
 * A transfer that is told to stop still holds its file until it returns. So the next one only
 * starts after that, even when the download it was for is already gone from the list.
 */
internal class DownloadQueue(
  private val store: DownloadQueueStore,
  private val host: QueueHost,
  private val listener: QueueListener,
  private var network: NetworkAccess,
  private val newTransfer: (TransferRequest, (Long, Long) -> Unit) -> Transfer
) {
  private enum class Stop { CANCELLED, PAUSED, INTERRUPTED }

  private class Running(
    val taskId: Int,
    val download: QueuedDownload,
    /** Another one once the app is back before a stop is heard of, see [interruptRevoked]. */
    @Volatile var permission: QueuePermission
  ) {
    lateinit var transfer: Transfer
    var stop: Stop? = null
    var onPaused: ((Long?) -> Unit)? = null
    var hasStarted = false
    /** The first report of a try comes with the headers, before anything is read. */
    var hasReceived = false
    var bytesWritten = 0L
  }

  private val lock = Any()
  private var downloads: List<QueuedDownload>
  private var failed: List<FailedTransfer>
  private var saved: SavedQueue
  private var running: Running? = null

  /** Given at the first try and kept for the next ones, by destination. */
  private val taskIds = mutableMapOf<String, Int>()

  init {
    saved = store.load()
    downloads = saved.downloads.mapNotNull(::reopened)
    failed = saved.failed
  }

  /** The queue as the last process left it, corrected by what is on disk. */
  private fun reopened(download: QueuedDownload): QueuedDownload? {
    val destination = File(download.destinationPath)
    val partial = PartialFile(destination)
    val wasRunning = download.state == QueueState.RUNNING
    if (wasRunning && partial.length == 0L && destination.exists()) {
      // Killed between the rename and the note of it.
      partial.discard()
      return null
    }
    val keptBytes = if (download.transcoded) 0 else partial.kept()?.bytes ?: 0
    if (wasRunning) return QueueRules.interrupted(download, keptBytes)
    // Nothing says so later: only a change of network does, and the app for a lost address.
    val cannotRun = download.access == null || QueueRules.missesNetwork(download, network)
    val waiting = if (cannotRun) QueueRules.withoutNetwork(download, host.now()) else download
    return waiting.copy(keptBytes = keptBytes)
  }

  /** Starts what can start. For any moment where that may have changed. */
  fun advance() = synchronized(lock) { settle() }

  /** [advance] for the app that comes to the front, see [QueueRules.onAppOpened]. */
  fun onAppOpened() = synchronized(lock) {
    downloads = downloads.map(QueueRules::onAppOpened)
    settle()
  }

  /**
   * Adds a download, or refreshes the one with the same destination, which keeps its place. One
   * that is running is left alone.
   *
   * @return its task, or -1 when it has none yet.
   * @throws IllegalStateException when another item has that destination: their files would mix.
   */
  fun enqueue(request: QueuedDownload): Int = synchronized(lock) {
    val path = request.destinationPath
    val known = find(path)
    val knownItem = known?.details?.itemId
    check(knownItem == null || knownItem == (request.details.itemId ?: knownItem)) {
      "Another download is already using this file"
    }
    failed = failed.filter { it.destinationPath != path }
    if (known == null) {
      // Else the next process would take those bytes for the start of this download. A transfer
      // that is still stopping has its own way of ending with them.
      if (request.keptBytes == 0L && running?.download?.destinationPath != path) discard(path)
      downloads = downloads + request
    } else if (known.state != QueueState.RUNNING) {
      replace(QueueRules.askedAgain(known, request))
    }
    settle()
    taskIds[path] ?: NO_TASK
  }

  /**
   * Takes a download out of the queue and keeps what can be resumed.
   *
   * @param onPaused gets the bytes kept, or null when there is nothing left to pause. Called once
   * the file is settled, on any thread.
   */
  fun pause(taskId: Int, onPaused: (Long?) -> Unit): Unit = synchronized(lock) {
    pause(find(taskId), onPaused)
  }

  /** The same for the download that writes to [path], which has no task while it is in line. */
  fun pauseTo(path: String, onPaused: (Long?) -> Unit): Unit = synchronized(lock) {
    pause(find(path), onPaused)
  }

  /** @return false when the task is not one of the queue. */
  fun cancel(taskId: Int): Boolean = synchronized(lock) {
    val download = find(taskId) ?: return false
    drop(download)
    settle()
    true
  }

  /**
   * Takes out the downloads with this address that wait, for their turn or for the first byte: the
   * app does not know the task before that.
   */
  fun cancelWaiting(url: String) = synchronized(lock) {
    downloads.filter {
      it.access?.url == url && (it.state != QueueState.RUNNING || running?.hasStarted == false)
    }.forEach(::drop)
    settle()
  }

  fun cancelAll() = synchronized(lock) {
    downloads.forEach(::drop)
    failed = emptyList()
    settle()
  }

  /** Each failure is given once. */
  fun takeFailed(): List<FailedTransfer> = synchronized(lock) {
    failed.also {
      failed = emptyList()
      settle()
    }
  }

  fun active(): List<ActiveDownload> = synchronized(lock) {
    downloads.map { download ->
      val state = when {
        download.access == null -> "queued"
        download.state == QueueState.RUNNING -> "running"
        download.state != QueueState.QUEUED -> "waiting"
        download.retry != null && QueueRules.missesNetwork(download, network) -> "waiting"
        else -> "queued"
      }
      ActiveDownload(
        taskIds[download.destinationPath] ?: NO_TASK, download.access?.url.orEmpty(),
        download.details.itemId, download.destinationPath, state
      )
    }
  }

  fun onNetwork(access: NetworkAccess): Unit = synchronized(lock) {
    if (access == network) return
    network = access
    val now = host.now()
    downloads = downloads.map {
      if (QueueRules.missesNetwork(it, access)) QueueRules.withoutNetwork(it, now) else it
    }
    val current = downloads.find { it.state == QueueState.RUNNING }
    if (current != null && QueueRules.missesNetwork(current, access)) stopRunning(Stop.INTERRUPTED)
    settle()
  }

  /**
   * The system takes back the time it gave. What runs stops, to go on from there once [host] lets
   * it. A transfer that was cancelled or paused is already on its way out, for its own reason.
   *
   * This comes from a thread of its own, so the app can be back first: the transfer then goes on,
   * if the system lets it run by now. It does not while a new job is still to start.
   *
   * @param lostNetwork whether that is why. The transfer is then stopped in any case: it would stay
   * on the network that is gone.
   */
  fun interruptRevoked(lostNetwork: Boolean = false): Unit = synchronized(lock) {
    val current = running ?: return
    if (current.stop != null || !current.permission.interrupted) return
    val renewed = if (lostNetwork) null else host.mayGoOn(status())
    if (renewed == null) stopRunning(Stop.INTERRUPTED) else current.permission = renewed
  }

  // Everything below assumes the lock is held.

  private fun find(path: String) = downloads.find { it.destinationPath == path }

  private fun find(taskId: Int) = downloads.find { taskIds[it.destinationPath] == taskId }

  private fun pause(download: QueuedDownload?, onPaused: (Long?) -> Unit) {
    if (download == null) {
      onPaused(null)
      return
    }
    if (download.state == QueueState.RUNNING) {
      stopRunning(Stop.PAUSED, onPaused)
    } else {
      onPaused(download.keptBytes)
    }
    remove(download.destinationPath)
    settle()
  }

  private fun replace(download: QueuedDownload) {
    downloads = downloads.map {
      if (it.destinationPath == download.destinationPath) download else it
    }
  }

  private fun remove(path: String) {
    downloads = downloads.filter { it.destinationPath != path }
    taskIds.remove(path)
  }

  private fun discard(path: String) = PartialFile(File(path)).discard()

  private fun drop(download: QueuedDownload) {
    if (download.state == QueueState.RUNNING) {
      stopRunning(Stop.CANCELLED)
    } else if (running?.download?.destinationPath != download.destinationPath) {
      discard(download.destinationPath)
    }
    remove(download.destinationPath)
  }

  private fun stopRunning(why: Stop, onPaused: ((Long?) -> Unit)? = null) {
    val current = running ?: return
    current.stop = why
    current.onPaused = onPaused
    current.transfer.stop()
  }

  /** Ends each change: what is due, what starts, what the host and the disk have to know. */
  private fun settle() {
    val now = host.now()
    for (download in downloads.filter { QueueRules.isOver(it, now) }) {
      fail(download, TransferFailure.CUT, download.keptBytes, "The connection was lost")
    }
    downloads = downloads.map {
      if (it.state == QueueState.WAITING_SPACE && QueueRules.isDue(it, now)) {
        QueueRules.afterSpaceCheck(it, host.freeBytes(it.destinationPath), now)
      } else {
        it
      }
    }

    val next = if (running == null) QueueRules.nextToStart(downloads, network, now) else null
    val before = downloads
    // Told first: the process must be kept alive before there is something to lose.
    if (next != null) replace(QueueRules.started(next))
    val permission = host.onStatus(status())
    if (next != null && permission == null) downloads = before
    save()
    if (next != null && permission != null) start(next, permission)
    host.wakeAt(QueueRules.nextLookAt(downloads, now))
  }

  private fun save() {
    val queue = SavedQueue(downloads, failed)
    // One that could not be written is tried again at the next change.
    if (queue != saved && store.save(queue)) saved = queue
  }

  private fun status(): QueueStatus {
    val alone = downloads.filter(QueueRules::goesOnAlone)
    val shown = downloads.find { it.state == QueueState.RUNNING }
      ?: alone.firstOrNull()
    return QueueStatus(
      goesOnAlone = alone.isNotEmpty(),
      needsAwake = downloads.any(QueueRules::needsAwake),
      allowsMetered = alone.isEmpty() || alone.any(QueueRules::allowsMetered),
      network = network,
      // A transfer that still stops may have left the list, but not its file.
      isLongWait = running == null && QueueRules.isLongWait(downloads, network),
      shown = shown?.let {
        val bytes = if (it.state == QueueState.RUNNING) running?.bytesWritten else null
        QueueStatus.Shown(it.details, shownState(it), bytes ?: it.keptBytes, it.totalBytes)
      }
    )
  }

  /** A new try has the server to reach first, which can take as long as giving up on it. */
  private fun shownState(download: QueuedDownload): QueueState {
    val isRetrying = download.state == QueueState.RUNNING && download.tries > 0
    return if (isRetrying && running?.hasReceived != true) QueueState.WAITING_SERVER
    else download.state
  }

  private fun start(download: QueuedDownload, permission: QueuePermission) {
    val access = download.access ?: return
    val taskId = taskIds.getOrPut(download.destinationPath, host::nextTaskId)
    val current = Running(taskId, download, permission)
    current.bytesWritten = download.keptBytes
    val request = TransferRequest(
      access.url, File(download.destinationPath), access.headers, download.transcoded,
      resume = download.keptBytes > 0
    )
    current.transfer = newTransfer(request) { bytesWritten, totalBytes ->
      synchronized(lock) { progressed(current, bytesWritten, totalBytes) }
    }
    running = current
    host.execute {
      val result = if (current.permission.interrupted) {
        TransferResult.Stopped(download.keptBytes)
      } else {
        current.transfer.runGuarded()
      }
      synchronized(lock) { ended(current, result) }
    }
  }

  private fun progressed(current: Running, bytesWritten: Long, totalBytes: Long) {
    if (current.stop != null) return
    var download = find(current.download.destinationPath) ?: return
    // Not against the bytes kept: a file that changed on the server starts over, from fewer.
    if (bytesWritten > current.bytesWritten) current.hasReceived = true
    current.bytesWritten = bytesWritten
    if (totalBytes > 0 && totalBytes != download.totalBytes) {
      download = download.copy(totalBytes = totalBytes)
      replace(download)
      save()
    }
    if (!current.hasStarted) {
      current.hasStarted = true
      listener.onStarted(current.taskId, download)
    }
    listener.onProgress(current.taskId, download, bytesWritten, totalBytes)
    host.onStatus(status())
  }

  private fun ended(current: Running, result: TransferResult) {
    running = null
    when (current.stop) {
      Stop.CANCELLED -> endCancelled(current, result)
      Stop.PAUSED -> endPaused(current, result)
      Stop.INTERRUPTED, null -> endInQueue(current, result)
    }
    settle()
  }

  private fun endCancelled(current: Running, result: TransferResult) {
    val path = current.download.destinationPath
    // Too late to stop it: nobody wants that file any more.
    if (result == TransferResult.Completed) File(path).delete()
    discard(path)
  }

  private fun endPaused(current: Running, result: TransferResult) {
    if (result == TransferResult.Completed) complete(current)
    current.onPaused?.invoke(
      when (result) {
        TransferResult.Completed -> null
        is TransferResult.Stopped -> result.keptBytes
        is TransferResult.Failed -> result.keptBytes
      }
    )
  }

  private fun endInQueue(current: Running, result: TransferResult) {
    val download = find(current.download.destinationPath) ?: return
    when (result) {
      TransferResult.Completed -> complete(current)
      is TransferResult.Stopped -> interrupt(current, download, result.keptBytes)
      is TransferResult.Failed -> {
        if (current.stop == Stop.INTERRUPTED || current.permission.interrupted) {
          return interrupt(current, download, result.keptBytes)
        }
        // Without the app's options, the first failure is final, but for bytes of an earlier
        // process that turn out to be worth nothing.
        val mayGoOn = download.retry != null || current.download.keptBytes > 0
        val waiting = if (!mayGoOn) null else QueueRules.afterFailure(
          download, result.failure, result.keptBytes, network, host.now(), current.bytesWritten
        )
        if (waiting == null) return fail(download, result.failure, result.keptBytes, result.message)
        waitAgain(current, waiting, result.failure)
      }
    }
  }

  private fun interrupt(current: Running, download: QueuedDownload, keptBytes: Long) {
    waitAgain(current, QueueRules.interrupted(download, keptBytes), TransferFailure.CUT)
  }

  private fun waitAgain(current: Running, waiting: QueuedDownload, failure: TransferFailure) {
    replace(waiting)
    // Part of the contract of the options.
    if (waiting.retry != null) listener.onRetrying(current.taskId, waiting, failure)
  }

  private fun complete(current: Running) {
    val download = find(current.download.destinationPath) ?: current.download
    remove(download.destinationPath)
    listener.onCompleted(current.taskId, download)
  }

  private fun fail(
    download: QueuedDownload,
    failure: TransferFailure,
    keptBytes: Long,
    message: String
  ) {
    val path = download.destinationPath
    val taskId = taskIds[path] ?: NO_TASK
    val kept = if (download.retry == null || download.transcoded) 0 else keptBytes
    if (kept == 0L) discard(path)
    remove(path)
    if (download.retry != null) {
      failed = failed + FailedTransfer(path, download.details.itemId, failure, kept, host.now())
    }
    listener.onFailed(taskId, download, failure, kept, message)
  }

  internal companion object {
    const val NO_TASK = -1
  }
}
