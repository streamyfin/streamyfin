package expo.modules.backgrounddownloader

/** What the downloads ask of the service that keeps the process alive. */
internal data class ServiceNeed(
  val needsAwake: Boolean,
  val shown: QueueStatus.Shown?
)

/**
 * Starts and stops the service as the downloads need it. One per process, free of Android types.
 *
 * A start is only asked for when no service is there or on its way, and a service is let go of
 * under the same lock as its stop. Otherwise a stop could land on a service whose start is not
 * answered yet, which kills the process, see [ForegroundPromotion].
 */
internal class ServiceKeeper(
  /** Context.startForegroundService(). False when the system refused. */
  private val start: () -> Boolean
) {
  interface Service {
    fun show(need: ServiceNeed)

    /** Leaves the foreground and stops. */
    fun stop()
  }

  private var service: Service? = null
  private var isStarting = false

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
   * From onStartCommand(), once the start is answered. [DownloadQueue.advance] has to follow: the
   * system may have started the service in a new process, where only the queue on disk tells
   * whether there is something to do.
   *
   * @param promoted whether the service is in the foreground.
   */
  @Synchronized
  fun onStarted(started: Service, promoted: Boolean) {
    isStarting = false
    isRefused = !promoted
    service = if (promoted) started else null
    if (!promoted) started.stop()
  }

  /** From onDestroy(). A service that was already replaced changes nothing. */
  @Synchronized
  fun onDestroyed(destroyed: Service) {
    if (service === destroyed) service = null
  }

  private fun sync(): Boolean {
    val current = service
    if (!queue.goesOnAlone && direct == 0) {
      service = null
      current?.stop()
      return true
    }
    if (current != null) {
      current.show(ServiceNeed(queue.needsAwake || direct > 0, queue.shown))
      return true
    }
    if (isStarting) return true
    if (isRefused) return false
    isStarting = start()
    isRefused = !isStarting
    return isStarting
  }
}
