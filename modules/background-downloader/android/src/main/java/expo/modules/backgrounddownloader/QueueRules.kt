package expo.modules.backgrounddownloader

/**
 * What the queue does next, as pure functions. The rules of the engine for its video lane
 * (retryPolicy.ts, transitions.ts and lanes.ts in providers/Downloads/engine), so that a download
 * fares the same with the app closed. Two differences:
 * - a refused address (401, 403) ends the download here, only the app can build another;
 * - a last cut is held for the time the system takes to say that the network is gone, instead of
 *   being reported and then taken back.
 */
internal object QueueRules {
  /**
   * Tries a whole interval apart, so ten minutes, before the wait is a long one. A server that
   * restarts is back by then; one that is down for the night is not worth a phone that stays awake.
   */
  private const val LONG_WAIT_TRIES = 10

  private enum class Rule { WAIT, COUNT, SPACE, RESTART, FAIL }

  /**
   * Request Timeout, Too Early and Too Many Requests, then what a proxy answers in place of the
   * server: GATEWAY_STATUSES in utils/errors.ts, which says what each one is.
   */
  private val WAIT_STATUSES = setOf(408, 425, 429, 421, 444, 502, 503, 504) + (520..526) + 530

  private fun ruleFor(failure: TransferFailure): Rule = when (failure.kind) {
    TransferFailure.Kind.UNREACHABLE -> Rule.WAIT
    TransferFailure.Kind.CUT, TransferFailure.Kind.INCOMPLETE -> Rule.COUNT
    TransferFailure.Kind.NO_SPACE -> Rule.SPACE
    TransferFailure.Kind.FILE_CHANGED -> Rule.RESTART
    TransferFailure.Kind.OTHER -> Rule.FAIL
    TransferFailure.Kind.HTTP -> {
      val status = failure.status ?: 0
      when {
        status == 416 -> Rule.RESTART
        status in WAIT_STATUSES -> Rule.WAIT
        // A success that failed: a web page came in place of the file.
        status >= 500 || status in 200..299 -> Rule.COUNT
        else -> Rule.FAIL
      }
    }
  }

  fun missesNetwork(download: QueuedDownload, network: NetworkAccess): Boolean =
    if (download.retry == null) {
      // Its first failure is final, and would cost the bytes that it has.
      network == NetworkAccess.NONE && download.keptBytes > 0
    } else {
      network == NetworkAccess.NONE || (network == NetworkAccess.METERED && !allowsMetered(download))
    }

  /** Without the app's options, a download takes the network there is. */
  fun allowsMetered(download: QueuedDownload): Boolean =
    download.retry == null || download.allowMetered

  /** Whether it can get further without the app. */
  fun goesOnAlone(download: QueuedDownload): Boolean = download.access != null &&
    (download.state != QueueState.WAITING_SPACE || download.retryAt != null)

  /** Whether the device must not sleep on it. A long wait is not worth the battery. */
  fun needsAwake(download: QueuedDownload): Boolean =
    download.state == QueueState.RUNNING || isShortWait(download)

  /**
   * Whether nothing moves until a server is back or the disk has room, and has not for a while.
   * Not for a queue that only waits for its network: the system watches that by itself.
   */
  fun isLongWait(downloads: List<QueuedDownload>, network: NetworkAccess): Boolean {
    val alone = downloads.filter(::goesOnAlone)
    // The next ones cannot start then, see nextToStart().
    val isHeld = alone.any(::holdsForSpace)
    return alone.any(::hasWaitedLong) && alone.all {
      when (it.state) {
        QueueState.RUNNING -> false
        QueueState.QUEUED -> isHeld || missesNetwork(it, network)
        QueueState.WAITING_SERVER -> hasWaitedLong(it) || (isHeld && !isShortWait(it))
        QueueState.WAITING_SPACE -> hasWaitedLong(it)
      }
    }
  }

  fun started(download: QueuedDownload): QueuedDownload =
    download.copy(state = QueueState.RUNNING, retryAt = null, failsAt = null)

  /** Stopped by the queue itself, which is no failure. */
  fun interrupted(running: QueuedDownload, keptBytes: Long): QueuedDownload =
    withKeptBytes(running, keptBytes).copy(state = QueueState.QUEUED)

  /**
   * The download after a failed transfer, or null when that was its last.
   *
   * @param received what the transfer had, more than [keptBytes] for one that starts over.
   */
  fun afterFailure(
    running: QueuedDownload,
    failure: TransferFailure,
    keptBytes: Long,
    network: NetworkAccess,
    now: Long,
    received: Long = keptBytes
  ): QueuedDownload? {
    val download = withKeptBytes(running, keptBytes)
    val rule = ruleFor(failure)
    if (rule == Rule.FAIL) return null
    if (rule == Rule.RESTART) {
      if (running.restarted) return null
      return download.copy(
        state = QueueState.QUEUED, keptBytes = 0, reachedBytes = 0, totalBytes = -1, attempts = 0,
        tries = 0, cutAt = null, restarted = true
      )
    }

    val retry = download.retry ?: return null
    if (rule == Rule.SPACE) {
      // Past its estimate, nothing tells the size any more: the room for it would be there at each
      // look, and the file would start over each time.
      val isSized = spaceNeeded(download) != null &&
        (download.totalBytes > 0 || received < download.details.estimatedTotalBytes)
      val retryAt = if (isSized) now + retry.intervalMs else null
      // The looks at the disk, from here on: the tries on a server are over.
      return download.copy(state = QueueState.WAITING_SPACE, tries = 1, retryAt = retryAt)
    }
    // Without the network it needs, a transfer cannot do anything but break.
    if (missesNetwork(download, network)) return download.copy(state = QueueState.QUEUED)

    val counted = rule == Rule.COUNT
    if (counted && download.attempts >= retry.limit) {
      if (failure.kind != TransferFailure.Kind.CUT) return null
      return download.copy(
        state = QueueState.WAITING_SERVER, retryAt = null, failsAt = now + retry.networkLossGraceMs
      )
    }
    return download.copy(
      state = QueueState.WAITING_SERVER,
      attempts = download.attempts + if (counted) 1 else 0,
      tries = download.tries + 1,
      retryAt = now + (retry.delaysMs.getOrNull(download.tries) ?: retry.intervalMs),
      // Any answer from the server, even an error, proves that the network was there.
      cutAt = when (failure.kind) {
        TransferFailure.Kind.CUT -> now
        TransferFailure.Kind.UNREACHABLE -> download.cutAt
        else -> null
      }
    )
  }

  /** Call it on each download that misses its network when the network changes. */
  fun withoutNetwork(download: QueuedDownload, now: Long): QueuedDownload {
    if (download.state != QueueState.WAITING_SERVER) return download
    val grace = download.retry?.networkLossGraceMs ?: 0
    val explained = download.failsAt == null && download.cutAt?.let { now - it <= grace } == true
    return download.copy(
      state = QueueState.QUEUED,
      attempts = maxOf(0, download.attempts - if (explained) 1 else 0),
      tries = 0, retryAt = null, cutAt = null, failsAt = null
    )
  }

  /** Whether the network had its time to explain the last cut. */
  fun isOver(download: QueuedDownload, now: Long): Boolean =
    isPast(download.failsAt, now, longest = download.retry?.networkLossGraceMs ?: 0)

  /** The room the rest of the file takes, or null when nothing tells its size. */
  fun spaceNeeded(download: QueuedDownload): Long? {
    val total = maxOf(download.totalBytes, download.details.estimatedTotalBytes)
      .takeIf { it > 0 } ?: return null
    return maxOf(0, total - download.keptBytes)
  }

  /** For a download that waits for space and [isDue]. */
  fun afterSpaceCheck(download: QueuedDownload, freeBytes: Long, now: Long): QueuedDownload {
    val needed = spaceNeeded(download) ?: return download
    return if (freeBytes >= needed) {
      download.copy(state = QueueState.QUEUED, tries = 0, retryAt = null)
    } else {
      download.copy(tries = download.tries + 1, retryAt = now + (download.retry?.intervalMs ?: 0))
    }
  }

  /**
   * The app is in front. A download that waits for space without a time to look again gets one try,
   * in its place: only that can tell whether there is room for it now.
   */
  fun onAppOpened(download: QueuedDownload): QueuedDownload =
    if (download.state != QueueState.WAITING_SPACE || download.retryAt != null) download
    else download.copy(state = QueueState.QUEUED, tries = 0)

  fun isDue(download: QueuedDownload, now: Long): Boolean {
    val waits = download.retry?.run { delaysMs + intervalMs }.orEmpty()
    return isPast(download.retryAt, now, longest = waits.maxOrNull() ?: 0)
  }

  /** What is further away than the [longest] wait there is was set before the clock went back. */
  private fun isPast(instant: Long?, now: Long, longest: Long): Boolean {
    val wait = (instant ?: return false) - now
    return wait <= 0 || wait > longest
  }

  /**
   * The download to start now, if any. One in a short wait, or without room, keeps its turn: the
   * next one would meet the same server or the same full disk. Unless nothing tells how much room
   * it needs: only the app starts that one again. After the short waits its server may be the
   * only one that is down, and it goes behind the queue.
   */
  fun nextToStart(
    downloads: List<QueuedDownload>,
    network: NetworkAccess,
    now: Long
  ): QueuedDownload? {
    if (downloads.any { it.state == QueueState.RUNNING }) return null
    val reachable = downloads.filter { it.access != null }
    val ready = reachable.filterNot { missesNetwork(it, network) }

    ready.firstOrNull { isShortWait(it) && isDue(it, now) }?.let { return it }
    if (reachable.any { holdsForSpace(it) || isShortWait(it) }) return null
    return ready.firstOrNull { it.state == QueueState.QUEUED }
      ?: ready.filter { it.state == QueueState.WAITING_SERVER && isDue(it, now) }
        .minByOrNull { it.retryAt ?: 0 }
  }

  /** When to look at the queue again if nothing else happens. */
  fun nextLookAt(downloads: List<QueuedDownload>, now: Long): Long? =
    downloads.filter { it.access != null }
      .mapNotNull { it.failsAt ?: it.retryAt }
      .filter { it > now }
      .minOrNull()

  /** The app asks for a download that is already here and not running. It keeps its place. */
  fun askedAgain(download: QueuedDownload, request: QueuedDownload): QueuedDownload {
    val sameFile = !request.transcoded && !download.transcoded
    return download.copy(
      access = request.access, details = request.details, transcoded = request.transcoded,
      allowMetered = request.allowMetered, retry = request.retry,
      state = QueueState.QUEUED, tries = 0, retryAt = null, failsAt = null,
      keptBytes = if (sameFile) download.keptBytes else 0,
      reachedBytes = if (sameFile) download.reachedBytes else 0,
      totalBytes = if (sameFile) download.totalBytes else -1
    )
  }

  private fun holdsForSpace(download: QueuedDownload): Boolean =
    download.state == QueueState.WAITING_SPACE && download.retryAt != null

  private fun hasWaitedLong(download: QueuedDownload): Boolean = when (download.state) {
    QueueState.WAITING_SERVER -> !isShortWait(download) &&
      download.tries > (download.retry?.delaysMs?.size ?: 0) + LONG_WAIT_TRIES
    // No short waits there: a disk does not make room in seconds.
    QueueState.WAITING_SPACE -> download.tries > LONG_WAIT_TRIES
    else -> false
  }

  private fun isShortWait(download: QueuedDownload): Boolean =
    download.state == QueueState.WAITING_SERVER &&
      (download.failsAt != null || download.tries <= (download.retry?.delaysMs?.size ?: 0))

  /** Notes where a transfer stopped. New ground clears the failures: they are not in a row. */
  private fun withKeptBytes(download: QueuedDownload, bytes: Long): QueuedDownload {
    val keptBytes = if (download.transcoded) 0 else bytes
    if (keptBytes <= download.reachedBytes) return download.copy(keptBytes = keptBytes)
    return download.copy(keptBytes = keptBytes, reachedBytes = keptBytes, attempts = 0, tries = 0)
  }
}
