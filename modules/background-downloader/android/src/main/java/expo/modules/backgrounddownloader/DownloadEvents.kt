package expo.modules.backgrounddownloader

/** What the app is told, in the words of BackgroundDownloader.types.ts. */
internal object DownloadEvents {
  fun started(taskId: Int, download: QueuedDownload) = event(
    download.details.itemId, "taskId" to taskId, "url" to download.access?.url
  )

  fun progress(taskId: Int, download: QueuedDownload, bytesWritten: Long, totalBytes: Long) = event(
    download.details.itemId,
    "taskId" to taskId,
    "bytesWritten" to bytesWritten,
    "totalBytes" to totalBytes,
    "progress" to if (totalBytes > 0) bytesWritten.toDouble() / totalBytes else 0.0
  )

  fun completed(taskId: Int, download: QueuedDownload) = event(
    download.details.itemId,
    "taskId" to taskId,
    "filePath" to download.destinationPath,
    "url" to download.access?.url
  )

  fun retrying(taskId: Int, download: QueuedDownload, failure: TransferFailure) = event(
    download.details.itemId,
    "taskId" to taskId,
    "failure" to describe(failure),
    "keptBytes" to download.keptBytes,
    "retryAt" to download.retryAt
  )

  fun failed(
    taskId: Int,
    download: QueuedDownload,
    failure: TransferFailure,
    keptBytes: Long,
    message: String
  ) = event(
    download.details.itemId,
    "taskId" to taskId,
    "error" to message,
    "failure" to describe(failure),
    "keptBytes" to keptBytes
  )

  fun active(download: ActiveDownload) = event(
    download.itemId,
    "taskId" to download.taskId,
    "url" to download.url,
    "destinationPath" to download.destinationPath,
    "state" to download.state
  )

  fun kept(failed: FailedTransfer) = event(
    failed.itemId,
    "destinationPath" to failed.destinationPath,
    "failure" to describe(failed.failure),
    "keptBytes" to failed.keptBytes,
    "failedAt" to failed.failedAt
  )

  private fun describe(failure: TransferFailure): Map<String, Any> =
    withoutNulls("kind" to failure.kind.code, "status" to failure.status)

  private fun event(itemId: String?, vararg fields: Pair<String, Any?>): Map<String, Any> =
    withoutNulls(*fields, "itemId" to itemId)

  /** The optional fields of the contract are absent, never null. */
  private fun withoutNulls(vararg fields: Pair<String, Any?>): Map<String, Any> =
    fields.mapNotNull { (name, value) -> value?.let { name to it } }.toMap()
}
