package expo.modules.backgrounddownloader

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.util.Log
import androidx.annotation.ChecksSdkIntAtLeast
import androidx.core.content.ContextCompat
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The downloads of this process, for the module and for the service, a job from Android 14 on.
 * Either may be the first here: the system starts the service again without the app.
 *
 * Locks: the queue's or the direct downloads', then the keeper's. Never the other way, so nothing
 * here calls the queue from inside the keeper.
 */
internal class DownloadRuntime private constructor(private val context: Context) : QueueHost {
  private val taskIds = AtomicInteger()
  private val threads = Executors.newCachedThreadPool()
  private val directThreads = Executors.newFixedThreadPool(MAX_DIRECT_TRANSFERS)
  private val clock = Executors.newSingleThreadScheduledExecutor()
  private var wake: ScheduledFuture<*>? = null

  private val client = OkHttpClient.Builder()
    .connectTimeout(30, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .build()

  @get:ChecksSdkIntAtLeast(api = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private val usesJobs: Boolean
    get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE

  private val keeper = if (usesJobs) {
    ServiceKeeper(
      isJob = true,
      cancel = { DownloadJobService.cancel(context) },
      isBarred = { DownloadJobService.isBarred(context) },
      isPending = { DownloadJobService.isPending(context) }
    ) { DownloadJobService.schedule(context, it) }
  } else {
    ServiceKeeper { startService() }
  }

  /** The app, when it is there. What happens without it, it finds on disk. */
  @Volatile
  private var app: QueueListener? = null

  /** Read from disk at the first use, which has to stay off the main thread. */
  val queue: DownloadQueue by lazy {
    val connectivity = context.getSystemService(ConnectivityManager::class.java)
    val network = connectivity.getNetworkCapabilities(connectivity.activeNetwork)
    val store = DownloadQueueStore(File(context.noBackupFilesDir, QUEUE_FILE), KeystoreSecretBox())
    DownloadQueue(store, this, ToApp(), accessOf(network), ::newTransfer)
      .also { watchNetwork(connectivity, it) }
  }

  val direct = DirectDownloads(
    nextTaskId = ::nextTaskId,
    execute = { directThreads.execute(it) },
    // Refused or not, the transfer runs: the app is there, or nobody would have asked.
    onCount = { keeper.onDirect(it) },
    newTransfer = ::newTransfer
  )

  fun attach(listener: QueueListener) {
    app = listener
  }

  /** Ends what lives with that app. The queue goes on. */
  fun detach(listener: QueueListener) {
    // The JS can be loaded again before the module of the old one is gone.
    if (app === listener) app = null
    direct.stopAll(listener)
  }

  /** For a request of the app: the system may let the service start again. */
  fun allow() = keeper.allow()

  fun startDirect(download: QueuedDownload, listener: QueueListener, userInitiated: Boolean): Int {
    val keepsService = userInitiated || !usesJobs
    if (keepsService) allow()
    return direct.start(download, listener, keepsService)
  }

  /** The app is loaded, maybe by a background task: that alone does not put it in front. */
  fun load() {
    keeper.allow()
    threads.execute { queue.advance() }
  }

  /** The app is in front. The keeper hears of it here, so in the same order as of [leave]. */
  fun resume() {
    keeper.onAppOpened()
    threads.execute { queue.onAppOpened() }
  }

  /** The app is no longer in front. */
  fun leave() {
    if (keeper.onAppLeft()) threads.execute { queue.interruptRevoked() }
  }

  /** From onStartCommand() or onStartJob(), see [ServiceKeeper.onStarted]. */
  fun onServiceStarted(service: ServiceKeeper.Service, promoted: Boolean) {
    keeper.onStarted(service, promoted)
    // Always tells the keeper what there is to do, so shows the service or stops it.
    threads.execute { queue.advance() }
  }

  fun onServiceDestroyed(service: ServiceKeeper.Service) = keeper.onDestroyed(service)

  /** From onStopJob(), see [ServiceKeeper.onStopped]. */
  fun onJobStopped(job: ServiceKeeper.Service, cause: StopCause): Boolean {
    val isNeeded = keeper.onStopped(job, cause)
    // Not here: the main thread would wait for a queue that is being written to disk.
    threads.execute { queue.interruptRevoked(lostNetwork = cause == StopCause.LOST_NETWORK) }
    return isNeeded
  }

  override fun now() = System.currentTimeMillis()

  override fun execute(transfer: () -> Unit) = threads.execute(transfer)

  override fun wakeAt(instant: Long?) {
    wake?.cancel(false)
    wake = instant?.let {
      clock.schedule({ queue.advance() }, maxOf(0, it - now()), TimeUnit.MILLISECONDS)
    }
  }

  /** The folder of a first download may not be there yet. */
  override fun freeBytes(path: String): Long =
    generateSequence(File(path).parentFile) { it.parentFile }.firstOrNull(File::exists)
      ?.usableSpace ?: 0

  override fun nextTaskId() = taskIds.incrementAndGet()

  override fun onStatus(status: QueueStatus) = keeper.onQueue(status)

  override fun mayGoOn(status: QueueStatus) = keeper.mayGoOn(status)

  private fun newTransfer(request: TransferRequest, onProgress: (Long, Long) -> Unit): Transfer =
    FileTransfer(client, request, onProgress)

  private fun startService(): Boolean = try {
    ContextCompat.startForegroundService(context, Intent(context, DownloadService::class.java))
    true
  } catch (e: IllegalStateException) {
    // Android 12 and later, from the background.
    Log.w(TAG, "The service may not start now: ${e.javaClass.simpleName}")
    false
  }

  private fun watchNetwork(connectivity: ConnectivityManager, queue: DownloadQueue) {
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = keeper.onNetworkGained()

      override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) =
        queue.onNetwork(accessOf(capabilities))

      override fun onLost(network: Network) = queue.onNetwork(NetworkAccess.NONE)
    }
    try {
      connectivity.registerDefaultNetworkCallback(callback)
    } catch (e: RuntimeException) {
      // Too many callbacks in this app. The downloads then keep the network they started with.
      Log.e(TAG, "Cannot follow the network", e)
    }
  }

  private inner class ToApp : QueueListener {
    override fun onStarted(taskId: Int, download: QueuedDownload) {
      app?.onStarted(taskId, download)
    }

    override fun onProgress(
      taskId: Int,
      download: QueuedDownload,
      bytesWritten: Long,
      totalBytes: Long
    ) {
      app?.onProgress(taskId, download, bytesWritten, totalBytes)
    }

    override fun onCompleted(taskId: Int, download: QueuedDownload) {
      app?.onCompleted(taskId, download)
    }

    override fun onRetrying(taskId: Int, download: QueuedDownload, failure: TransferFailure) {
      app?.onRetrying(taskId, download, failure)
    }

    override fun onFailed(
      taskId: Int,
      download: QueuedDownload,
      failure: TransferFailure,
      keptBytes: Long,
      message: String
    ) {
      app?.onFailed(taskId, download, failure, keptBytes, message)
    }
  }

  companion object {
    private const val TAG = "DownloadRuntime"
    private const val QUEUE_FILE = "downloads-queue.json"

    /** What OkHttp by itself runs at once towards one server. */
    private const val MAX_DIRECT_TRANSFERS = 5

    @Volatile
    private var instance: DownloadRuntime? = null

    fun of(context: Context): DownloadRuntime = instance ?: synchronized(this) {
      instance ?: DownloadRuntime(context.applicationContext).also { instance = it }
    }

    /**
     * Not whether the network is VALIDATED: a home server is reached on one without internet.
     */
    private fun accessOf(capabilities: NetworkCapabilities?): NetworkAccess = when {
      capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) != true ->
        NetworkAccess.NONE
      capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ->
        NetworkAccess.UNMETERED
      else -> NetworkAccess.METERED
    }
  }
}
