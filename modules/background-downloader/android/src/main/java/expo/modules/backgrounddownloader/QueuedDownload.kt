package expo.modules.backgrounddownloader

/** Where a download comes from. Both parts are secrets: never logged, never on disk in clear. */
internal data class DownloadAccess(val url: String, val headers: Map<String, String>) {
  override fun toString() = "DownloadAccess(hidden)"
}

/** What the app said about a download, for its events and its notification. */
internal data class DownloadDetails(
  val itemId: String? = null,
  val title: String? = null,
  /** Translated by the app, keyed by state. */
  val labels: Map<String, String> = emptyMap(),
  val estimatedTotalBytes: Long = 0
)

/** `DownloadRetryPolicy` of the JS contract. */
internal data class RetryPolicy(
  val limit: Int,
  val delaysMs: List<Long>,
  val intervalMs: Long,
  val networkLossGraceMs: Long
)

internal enum class NetworkAccess { NONE, METERED, UNMETERED }

internal enum class QueueState { QUEUED, RUNNING, WAITING_SERVER, WAITING_SPACE }

/**
 * A download of the queue, known by its destination. One that waits for a network is QUEUED:
 * whether it can run is asked of the network, not remembered.
 */
internal data class QueuedDownload(
  val destinationPath: String,
  /** Null once it can no longer be read back. The download then waits for the app to ask again. */
  val access: DownloadAccess?,
  val details: DownloadDetails = DownloadDetails(),
  /** The server converts the file: a transfer has no byte to resume from. */
  val transcoded: Boolean = false,
  val allowMetered: Boolean = true,
  /** Null when the first failure is final. */
  val retry: RetryPolicy? = null,
  val state: QueueState = QueueState.QUEUED,
  val keptBytes: Long = 0,
  /** The furthest a transfer has been. */
  val reachedBytes: Long = 0,
  /** -1 as long as the server has not said. */
  val totalBytes: Long = -1,
  /** Breaks in a row that count towards the limit. */
  val attempts: Int = 0,
  /** Waits in a row, which set the length of the next one. */
  val tries: Int = 0,
  val retryAt: Long? = null,
  /** When it broke in a way that a lost network would explain. */
  val cutAt: Long? = null,
  /** Out of tries: when the failure becomes final, unless the network turns out to be gone. */
  val failsAt: Long? = null,
  /** Has already started over because the file changed. */
  val restarted: Boolean = false
)
