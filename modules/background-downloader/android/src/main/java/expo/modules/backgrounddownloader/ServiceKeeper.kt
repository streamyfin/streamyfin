package expo.modules.backgrounddownloader

/** What the downloads ask of the service that keeps the process alive. */
internal data class ServiceNeed(
  val needsAwake: Boolean,
  val shown: QueueStatus.Shown?
)

/**
 * Starts and stops the service as the downloads need it. One per process, free of Android types.
 * On Android 14 and later the service is a job, see [DownloadJobService].
 *
 * A start is only asked for when no service is there or on its way, and a service is let go of
 * under the same lock as its stop. Otherwise a stop could land on a service whose start is not
 * answered yet, which kills the process, see [ForegroundPromotion].
 */
internal class ServiceKeeper(
  /**
   * Whether it only runs on the networks it was started for, as a job does. It can then be started
   * again to replace the first one, which a service cannot, see above.
   */
  private val isHeldToNetwork: Boolean = false,
  /** Context.startForegroundService() or JobScheduler.schedule(). False when the system refused. */
  private val start: (allowsMetered: Boolean) -> Boolean
) {
  interface Service {
    /** Whether it also runs on mobile data. */
    val allowsMetered: Boolean get() = true

    fun show(need: ServiceNeed)

    /** Takes its notification away and ends. */
    fun stop()
  }

  private var service: Service? = null

  /** Whether the one on its way allows mobile data, null when none is. */
  private var starting: Boolean? = null

  /** Kept until [allow], or each step of a running transfer would ask again. */
  private var isRefused = false
  private var queue = QueueStatus()
  private var direct = 0

  /** @return false when the system does not let the app work now. */
  @Synchronized
  fun onQueue(status: QueueStatus): Boolean {
    queue = status
    return sync()
  }

  /** The number of transfers outside of the queue. */
  @Synchronized
  fun onDirect(count: Int): Boolean {
    direct = count
    return sync()
  }

  /** The app is in front: a refusal may be over. */
  @Synchronized
  fun allow() {
    isRefused = false
  }

  /**
   * From onStartCommand(), once the start is answered, or from onStartJob(). [DownloadQueue.advance] has to follow: the
   * system may have started the service in a new process, where only the queue on disk tells
   * whether there is something to do.
   *
   * @param promoted whether the service is in the foreground.
   */
  @Synchronized
  fun onStarted(started: Service, promoted: Boolean) {
    starting = null
    isRefused = !promoted
    service = if (promoted) started else null
    if (!promoted) started.stop()
  }

  /** From onDestroy(). A service that was already replaced changes nothing. */
  @Synchronized
  fun onDestroyed(destroyed: Service) {
    if (service === destroyed) service = null
  }

  /**
   * From onStopJob(). The system starts the job again when it sees fit: until then nothing may
   * run, unless the app comes to the front first.
   *
   * @return false when the downloads had already let go of that job: they were over, or another
   * job takes its place. What runs then goes on.
   */
  @Synchronized
  fun onStopped(stopped: Service): Boolean {
    if (service !== stopped) return false
    service = null
    isRefused = true
    return true
  }

  private fun sync(): Boolean {
    val current = service
    if (!queue.goesOnAlone && direct == 0) {
      service = null
      current?.stop()
      return true
    }
    current?.show(ServiceNeed(queue.needsAwake || direct > 0, queue.shown))

    val needsMetered = !isHeldToNetwork || queue.allowsMetered || direct > 0
    val allowsMetered = current?.allowsMetered ?: starting
    val isKept = allowsMetered != null
    if (isKept && (allowsMetered == true || !needsMetered)) return true
    if (isRefused) return isKept
    if (!start(needsMetered)) {
      isRefused = true
      return isKept
    }
    service = null
    starting = needsMetered
    return true
  }
}
