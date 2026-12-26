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
   * Whether it is a job. One only runs on the networks it was started for, and can be replaced or
   * taken back before it runs, which a service cannot, see above.
   */
  private val isJob: Boolean = false,
  /** Takes back the job that does not run yet. */
  private val cancel: () -> Unit = {},
  /** Whether the user lets the app have no job at all. Asked after a refusal. */
  private val isBarred: () -> Boolean = { false },
  /** Context.startForegroundService() or JobScheduler.schedule(). False when the system refused. */
  private val start: (allowsMetered: Boolean) -> Boolean
) {
  interface Service {
    /** Whether it also runs on mobile data. */
    val allowsMetered: Boolean get() = true

    fun show(need: ServiceNeed)

    /** Takes its notification away and ends. */
    fun stop()

    /**
     * Ends for now, for the system to start it again later.
     *
     * @return false when the system would not, as for a service: it then goes on.
     */
    fun handBack(): Boolean = false
  }

  private var service: Service? = null

  /** Whether the one on its way allows mobile data, null when none is. */
  private var starting: Boolean? = null

  /** Kept until [allow], or each step of a running transfer would ask again. */
  private var isRefused = false

  /** Whether the system has a job to run later. The process before this one may have left it. */
  private var isScheduled = isJob

  /** The job given back, for as long as the system is to start it again. */
  private var givenBack: Service? = null

  /** Whether a network came since the job started. */
  private var hasNewNetwork = false
  private var isAppOpen = false

  /** Refused for good, so there is only the open app to keep the process alive. */
  private var needsApp = false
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

  /** The app asks for something: a refusal may be over. */
  @Synchronized
  fun allow() {
    isRefused = false
  }

  /** The app is in front. */
  @Synchronized
  fun onAppOpened() {
    isAppOpen = true
    isRefused = false
  }

  /** @return whether what runs has to stop: nothing keeps the process alive any more. */
  @Synchronized
  fun onAppLeft(): Boolean {
    isAppOpen = false
    return needsApp
  }

  /**
   * For what [onAppLeft] or [onStopped] has to stop, which happens a moment later: whether the app
   * is in front, maybe back since, and the system lets it work.
   */
  @Synchronized
  fun mayGoOn(status: QueueStatus): Boolean = isAppOpen && onQueue(status)

  /**
   * To call before the queue hears of it. The system takes its time to start a stopped job again,
   * up to minutes after a few losses. With the app open, a new one starts at once.
   */
  @Synchronized
  fun onNetworkGained() {
    hasNewNetwork = true
    if (isAppOpen) isRefused = false
  }

  /**
   * From onStartCommand(), once the start is answered, or from onStartJob(). [DownloadQueue.advance]
   * has to follow: the system may have started the service in a new process, where only the queue on
   * disk tells whether there is something to do.
   *
   * @param promoted whether the service is in the foreground.
   */
  @Synchronized
  fun onStarted(started: Service, promoted: Boolean) {
    starting = null
    isScheduled = false
    givenBack = null
    hasNewNetwork = false
    needsApp = false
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
   * @param lostNetwork whether that is why. The network can be back before the stop is heard of:
   * with the app open, [onNetworkGained] then came too early to help.
   * @return false when the downloads had already let go of that job: they were over, or another
   * job takes its place. What runs then goes on.
   */
  @Synchronized
  fun onStopped(stopped: Service, lostNetwork: Boolean = false): Boolean {
    // This stop was on its way before [Service.handBack], so only this answer counts.
    if (givenBack === stopped) return true
    if (service !== stopped) return false
    service = null
    isScheduled = true
    isRefused = !(lostNetwork && hasNewNetwork && isAppOpen)
    return true
  }

  private fun sync(): Boolean {
    val current = service
    if (!queue.goesOnAlone && direct == 0) {
      service = null
      current?.stop()
      if (isScheduled) takeBack()
      return true
    }
    // With the app in front the phone is awake anyway, and somebody may be waiting for it.
    if (queue.isLongWait && direct == 0 && !isAppOpen && current?.handBack() == true) {
      service = null
      givenBack = current
      isScheduled = true
      isRefused = true
      return false
    }
    current?.show(ServiceNeed(queue.needsAwake || direct > 0, queue.shown))

    val needsMetered = !isJob || queue.allowsMetered || direct > 0
    val allowsMetered = current?.allowsMetered ?: starting
    if (allowsMetered != null && (allowsMetered || !needsMetered)) return true
    if (!isRefused) {
      if (start(needsMetered)) {
        service = null
        starting = needsMetered
        isScheduled = isJob
        givenBack = null
        needsApp = false
        return true
      }
      isRefused = true
      needsApp = isBarred()
    }
    // The job that is there may do for a part of the work, but only once it runs.
    return current != null || (needsApp && isAppOpen)
  }

  /** Else the system would start the app for it, days later maybe, with nothing left to do. */
  private fun takeBack() {
    cancel()
    isScheduled = false
    givenBack = null
    starting = null
  }
}
