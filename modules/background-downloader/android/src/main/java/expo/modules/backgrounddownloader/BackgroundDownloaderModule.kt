package expo.modules.backgrounddownloader

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The app's side of [DownloadRuntime], which outlives it. */
class BackgroundDownloaderModule : Module() {
  private val downloads by lazy {
    DownloadRuntime.of(requireNotNull(appContext.reactContext))
  }

  private val listener = object : QueueListener {
    override fun onStarted(taskId: Int, download: QueuedDownload) =
      sendEvent("onDownloadStarted", DownloadEvents.started(taskId, download))

    override fun onProgress(
      taskId: Int,
      download: QueuedDownload,
      bytesWritten: Long,
      totalBytes: Long
    ) = sendEvent(
      "onDownloadProgress", DownloadEvents.progress(taskId, download, bytesWritten, totalBytes)
    )

    override fun onCompleted(taskId: Int, download: QueuedDownload) =
      sendEvent("onDownloadComplete", DownloadEvents.completed(taskId, download))

    override fun onRetrying(taskId: Int, download: QueuedDownload, failure: TransferFailure) =
      sendEvent("onDownloadRetrying", DownloadEvents.retrying(taskId, download, failure))

    override fun onFailed(
      taskId: Int,
      download: QueuedDownload,
      failure: TransferFailure,
      keptBytes: Long,
      message: String
    ) = sendEvent(
      "onDownloadError", DownloadEvents.failed(taskId, download, failure, keptBytes, message)
    )
  }

  override fun definition() = ModuleDefinition {
    Name("BackgroundDownloader")

    Events(
      "onDownloadProgress",
      "onDownloadComplete",
      "onDownloadError",
      "onDownloadRetrying",
      "onDownloadStarted"
    )

    OnCreate {
      downloads.attach(listener)
      downloads.load()
    }

    OnActivityEntersForeground {
      downloads.resume()
    }

    OnActivityEntersBackground {
      downloads.leave()
    }

    OnDestroy {
      downloads.detach(listener)
    }

    AsyncFunction("startDownload") { url: String, destinationPath: String?, metadata: DownloadMetadataRecord?, headers: Map<String, String>? ->
      downloads.startDirect(download(url, destinationPath, metadata, headers), listener, userInitiated = true)
    }

    AsyncFunction("startCacheDownload") { url: String, destinationPath: String?, metadata: DownloadMetadataRecord?, headers: Map<String, String>? ->
      downloads.startDirect(download(url, destinationPath, metadata, headers), listener, userInitiated = false)
    }

    AsyncFunction("enqueueDownload") { url: String, destinationPath: String?, metadata: DownloadMetadataRecord?, headers: Map<String, String>?, options: ManagedOptionsRecord? ->
      val download = download(url, destinationPath, metadata, headers)
      downloads.allow()
      downloads.queue.enqueue(
        if (options == null) download else download.copy(
          transcoded = options.transcoded,
          keptBytes = options.keptBytes.toLong(),
          allowMetered = options.allowMetered,
          retry = options.retry?.toPolicy()
        )
      )
    }

    AsyncFunction("pauseDownload") { taskId: Int, promise: Promise ->
      downloads.queue.pause(taskId) { keptBytes -> promise.resolve(keptBytes?.toDouble()) }
    }

    AsyncFunction("pauseDownloadTo") { destinationPath: String, promise: Promise ->
      downloads.queue.pauseTo(destinationPath) { keptBytes ->
        promise.resolve(keptBytes?.toDouble())
      }
    }

    AsyncFunction("takeFailedDownloads") {
      downloads.queue.takeFailed().map(DownloadEvents::kept)
    }

    Function("cancelDownload") { taskId: Int ->
      if (!downloads.queue.cancel(taskId)) downloads.direct.cancel(taskId)
      Unit
    }

    Function("cancelQueuedDownload") { url: String ->
      downloads.queue.cancelWaiting(url)
    }

    Function("cancelAllDownloads") {
      downloads.queue.cancelAll()
      downloads.direct.stopAll()
    }

    AsyncFunction("getActiveDownloads") {
      (downloads.queue.active() + downloads.direct.active()).map(DownloadEvents::active)
    }
  }

  private fun download(
    url: String,
    destinationPath: String?,
    metadata: DownloadMetadataRecord?,
    headers: Map<String, String>?
  ) = QueuedDownload(
    destinationPath = requireNotNull(destinationPath) { "Destination path is required" },
    access = DownloadAccess(url, headers.orEmpty()),
    details = metadata?.toDetails() ?: DownloadDetails()
  )
}
