package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeService(
  override val allowsMetered: Boolean = true,
  private val isJob: Boolean = false
) : ServiceKeeper.Service {
  val shown = mutableListOf<ServiceNeed>()
  var stops = 0
  var handBacks = 0

  override fun show(need: ServiceNeed) {
    shown += need
  }
  override fun stop() {
    stops++
  }
  override fun handBack(): Boolean {
    if (isJob) handBacks++
    return isJob
  }
}

private val BUSY = QueueStatus(goesOnAlone = true, needsAwake = true)
private val BUSY_ON_WIFI = BUSY.copy(allowsMetered = false)
private val WAITING_FOR_WIFI = BUSY_ON_WIFI.copy(needsAwake = false, network = NetworkAccess.METERED)
private val IDLE = QueueStatus()
private val LONG_WAIT = QueueStatus(goesOnAlone = true, isLongWait = true)

class ServiceKeeperTest {
  private var starts = 0
  private var accepts = true
  private val service = FakeService()
  private val keeper = ServiceKeeper {
    starts++
    accepts
  }

  /** What onStartCommand does. */
  private fun started(service: FakeService, status: QueueStatus) {
    keeper.onStarted(service, promoted = true)
    keeper.onQueue(status)
  }

  @Test
  fun `the service is started once, however much there is to do`() {
    assertNotNull(keeper.onQueue(BUSY))
    assertTrue(keeper.onDirect(1))
    started(service, BUSY)
    assertNotNull(keeper.onQueue(BUSY))

    assertEquals(1, starts)
    assertEquals(2, service.shown.size)
  }

  @Test
  fun `work that ends before the service is there stops it once its start is answered`() {
    keeper.onQueue(BUSY)
    keeper.onQueue(IDLE)
    assertEquals(0, service.stops)

    started(service, IDLE)
    assertEquals(1, service.stops)
    assertTrue(service.shown.isEmpty())
  }

  @Test
  fun `the service stays for a transfer outside of the queue`() {
    keeper.onQueue(BUSY)
    started(service, BUSY)
    keeper.onDirect(1)
    keeper.onQueue(IDLE)
    assertEquals(0, service.stops)
    assertTrue(service.shown.last().needsAwake)

    keeper.onDirect(0)
    assertEquals(1, service.stops)
  }

  @Test
  fun `work that comes after a stop starts another service`() {
    keeper.onQueue(BUSY)
    started(service, IDLE)
    keeper.onQueue(BUSY)
    assertEquals(2, starts)

    val next = FakeService()
    started(next, BUSY)
    // The first one is only destroyed now.
    keeper.onDestroyed(service)
    keeper.onQueue(BUSY)
    assertEquals(2, starts)
    assertEquals(2, next.shown.size)
  }

  @Test
  fun `a refused start is not asked for again until the app is in front`() {
    accepts = false
    assertNull(keeper.onQueue(BUSY))
    assertNull(keeper.onQueue(BUSY))
    assertEquals(1, starts)

    accepts = true
    keeper.allow()
    assertNotNull(keeper.onQueue(BUSY))
    assertEquals(2, starts)
  }

  @Test
  fun `a service that may not come to the foreground is stopped, and nothing more starts`() {
    keeper.onQueue(BUSY)
    keeper.onStarted(service, promoted = false)

    assertEquals(1, service.stops)
    assertNull(keeper.onQueue(BUSY))
    assertEquals(1, starts)
  }

  @Test
  fun `a service that the system started by itself is used as it is`() {
    started(service, BUSY)

    assertEquals(0, starts)
    assertEquals(1, service.shown.size)
  }

  @Test
  fun `a service that the system destroyed is started again`() {
    keeper.onQueue(BUSY)
    started(service, BUSY)
    keeper.onDestroyed(service)
    keeper.onQueue(BUSY)

    assertEquals(2, starts)
  }

  @Test
  fun `a service carries any work, so it is never started again for mobile data`() {
    keeper.onQueue(BUSY_ON_WIFI)
    keeper.onQueue(BUSY)

    assertEquals(1, starts)
  }

  // A job: held to the networks it was asked for, stopped and started again by the system.

  /** For each job asked for, whether it may use mobile data. */
  private val jobs = mutableListOf<Boolean>()
  private var cancels = 0
  private var isBarred = false
  private var isPending = true
  private val jobKeeper = ServiceKeeper(
    isJob = true, cancel = { cancels++ }, isBarred = { isBarred }, isPending = { isPending }
  ) { allowsMetered ->
    jobs += allowsMetered
    accepts
  }

  /** What onStartJob does. */
  private fun startedJob(status: QueueStatus, allowsMetered: Boolean = true): FakeService =
    FakeService(allowsMetered, isJob = true).also {
      jobKeeper.onStarted(it, promoted = true)
      jobKeeper.onQueue(status)
    }

  @Test
  fun `an accepted job leaves downloads waiting for the start callback`() {
    val offline = BUSY.copy(network = NetworkAccess.NONE)
    assertNull(jobKeeper.onQueue(offline))
    assertNull(jobKeeper.onQueue(offline))
    assertEquals(listOf(true), jobs)

    startedJob(offline)
    assertNull(jobKeeper.onQueue(offline))
    assertNotNull(jobKeeper.onQueue(BUSY))
  }

  @Test
  fun `after a job that the system stopped nothing runs until the system starts the next`() {
    jobKeeper.onQueue(BUSY)
    val job = startedJob(BUSY)
    assertTrue(jobKeeper.onStopped(job))

    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(0, job.stops)
    assertEquals(1, jobs.size)

    val next = startedJob(BUSY)
    assertNotNull(jobKeeper.onQueue(BUSY))
    assertEquals(2, next.shown.size)
    assertEquals(1, jobs.size)
  }

  @Test
  fun `the app in front does not wait for the system to start a stopped job again`() {
    jobKeeper.onStopped(startedJob(BUSY))
    jobKeeper.allow()

    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(1, jobs.size)
  }

  @Test
  fun `a job that was over when the system stopped it holds nothing back`() {
    val job = startedJob(BUSY)
    jobKeeper.onQueue(IDLE)

    assertFalse(jobKeeper.onStopped(job))
    assertNull(jobKeeper.onQueue(BUSY))
  }

  @Test
  fun `a job is asked for with the networks that its work may use`() {
    jobKeeper.onQueue(BUSY_ON_WIFI)
    assertEquals(listOf(false), jobs)

    jobKeeper.onStopped(startedJob(IDLE))
    jobKeeper.onQueue(BUSY)
    assertEquals(listOf(false, true), jobs)
  }

  @Test
  fun `work that may use mobile data replaces a job for Wi-Fi only`() {
    val job = startedJob(BUSY_ON_WIFI, allowsMetered = false)
    val permission = checkNotNull(jobKeeper.onQueue(BUSY_ON_WIFI))
    assertNull(jobKeeper.onQueue(BUSY))
    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(listOf(true), jobs)
    assertFalse(permission.interrupted)

    assertFalse(jobKeeper.onStopped(job, StopCause.REPLACED))
    assertFalse(permission.interrupted)
    assertEquals(0, job.stops)
    assertNull(jobKeeper.onQueue(BUSY))

    startedJob(BUSY)
    assertFalse(checkNotNull(jobKeeper.onQueue(BUSY)).interrupted)
    assertEquals(listOf(true), jobs)
  }

  @Test
  fun `a stop for another reason interrupts the transfer while a replacement is on its way`() {
    for (cause in listOf(StopCause.LOST_NETWORK, StopCause.OTHER)) {
      val job = startedJob(BUSY_ON_WIFI, allowsMetered = false)
      val permission = checkNotNull(jobKeeper.onQueue(BUSY_ON_WIFI))
      jobKeeper.onQueue(BUSY)

      assertFalse(jobKeeper.onStopped(job, cause))
      assertTrue("$cause", permission.interrupted)
      assertNull(jobKeeper.onQueue(BUSY))

      startedJob(BUSY)
      assertFalse("$cause", checkNotNull(jobKeeper.onQueue(BUSY)).interrupted)
    }
  }

  @Test
  fun `a job for Wi-Fi only that is on its way is replaced as well`() {
    jobKeeper.onQueue(BUSY_ON_WIFI)
    jobKeeper.onQueue(BUSY)
    jobKeeper.onQueue(BUSY)

    assertEquals(listOf(false, true), jobs)
  }

  @Test
  fun `a transfer outside of the queue may use mobile data`() {
    startedJob(BUSY_ON_WIFI, allowsMetered = false)
    jobKeeper.onDirect(1)

    assertEquals(listOf(true), jobs)
  }

  @Test
  fun `a refused replacement leaves the job as it is until the app is in front`() {
    val job = startedJob(BUSY_ON_WIFI, allowsMetered = false)
    accepts = false
    assertNotNull(jobKeeper.onQueue(BUSY))
    assertNotNull(jobKeeper.onQueue(BUSY))
    assertEquals(1, jobs.size)
    assertEquals(3, job.shown.size)

    accepts = true
    jobKeeper.allow()
    jobKeeper.onQueue(BUSY)
    assertEquals(2, jobs.size)
  }

  @Test
  fun `a job is restricted to Wi-Fi once its remaining work cannot use cellular`() {
    val job = startedJob(BUSY)
    assertNotNull(jobKeeper.onQueue(BUSY_ON_WIFI))
    assertTrue(jobs.isEmpty())
    assertNull(jobKeeper.onQueue(WAITING_FOR_WIFI))

    assertEquals(listOf(false), jobs)
    assertEquals(3, job.shown.size)
  }

  @Test
  fun `a job on cellular gives up its wake lock when an unmetered replacement is refused`() {
    val job = startedJob(BUSY)
    accepts = false

    assertNull(jobKeeper.onQueue(WAITING_FOR_WIFI))
    assertNull(jobKeeper.onQueue(WAITING_FOR_WIFI))
    assertEquals(1, job.handBacks)
    assertEquals(listOf(false), jobs)
  }

  @Test
  fun `a refused replacement of a job that does not run yet starts nothing`() {
    jobKeeper.onQueue(BUSY_ON_WIFI)
    accepts = false

    assertNull(jobKeeper.onQueue(BUSY))
    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(listOf(false, true), jobs)
  }

  @Test
  fun `opening the app asks again for a job that the system dropped`() {
    jobKeeper.onQueue(BUSY)
    isPending = false
    jobKeeper.onAppOpened()

    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(listOf(true, true), jobs)
  }

  @Test
  fun `opening the app leaves a job that the system still has`() {
    jobKeeper.onQueue(BUSY)
    jobKeeper.onAppOpened()

    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(listOf(true), jobs)
  }

  // A job that waits for its network, or for the system to start it again, outlives the app.

  @Test
  fun `a job on its way is taken back once there is nothing left to do`() {
    jobKeeper.onQueue(BUSY)
    jobKeeper.onQueue(IDLE)
    jobKeeper.onQueue(IDLE)
    assertEquals(1, cancels)

    jobKeeper.onQueue(BUSY)
    assertEquals(2, jobs.size)
  }

  @Test
  fun `a job that the system would start again is taken back as well`() {
    jobKeeper.onStopped(startedJob(BUSY))
    jobKeeper.onQueue(IDLE)

    assertEquals(1, cancels)
  }

  @Test
  fun `a job of an earlier process is taken back when nothing needs it`() {
    jobKeeper.onQueue(IDLE)

    assertEquals(1, cancels)
  }

  @Test
  fun `a job that runs ends by itself`() {
    val job = startedJob(BUSY)
    jobKeeper.onQueue(IDLE)

    assertEquals(1, job.stops)
    assertEquals(0, cancels)
  }

  @Test
  fun `a service on its way is not taken back, its start is owed an answer`() {
    keeper.onQueue(BUSY)
    keeper.onQueue(IDLE)
    keeper.onQueue(BUSY)

    assertEquals(1, starts)
  }

  // A long wait: the phone may sleep, and the system says when to look again.

  @Test
  fun `a job is given back in a long wait, and nothing runs until the system starts the next`() {
    val job = startedJob(BUSY)
    assertNull(jobKeeper.onQueue(LONG_WAIT))
    assertNull(jobKeeper.onQueue(BUSY))

    assertEquals(1, job.handBacks)
    assertEquals(listOf(0, 0, 0), listOf(job.stops, cancels, jobs.size))
  }

  @Test
  fun `a stop that crosses a job given back still has the system start it again`() {
    val job = startedJob(LONG_WAIT)

    assertTrue(jobKeeper.onStopped(job))
    assertNull(jobKeeper.onQueue(LONG_WAIT))
    assertEquals(0, jobs.size)
  }

  @Test
  fun `a job given back is not started again once there is nothing left to do`() {
    val job = startedJob(LONG_WAIT)
    jobKeeper.onQueue(IDLE)

    assertFalse(jobKeeper.onStopped(job))
  }

  @Test
  fun `a job given back is not started again once another takes its place`() {
    val job = startedJob(LONG_WAIT)
    jobKeeper.allow()
    jobKeeper.onQueue(BUSY)

    assertFalse(jobKeeper.onStopped(job))
    assertNull(jobKeeper.onQueue(BUSY))
  }

  @Test
  fun `a request of the app is not enough to hold on to the job in a long wait`() {
    val job = startedJob(BUSY)
    jobKeeper.allow()

    assertNull(jobKeeper.onQueue(LONG_WAIT))
    assertEquals(1, job.handBacks)
  }

  @Test
  fun `the job that the system starts again has its try, then is given back as well`() {
    jobKeeper.onQueue(BUSY)
    startedJob(LONG_WAIT)
    val next = startedJob(BUSY)
    assertNotNull(jobKeeper.onQueue(BUSY))
    assertEquals(0, next.handBacks)

    jobKeeper.onQueue(LONG_WAIT)
    assertEquals(1, next.handBacks)
    assertEquals(1, jobs.size)
  }

  @Test
  fun `a request of the app does not wait for the system to start a job that was given back`() {
    startedJob(LONG_WAIT)
    jobKeeper.allow()

    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(1, jobs.size)
  }

  @Test
  fun `a job that was given back is taken back once there is nothing left to do`() {
    startedJob(LONG_WAIT)
    jobKeeper.onQueue(IDLE)

    assertEquals(1, cancels)
  }

  @Test
  fun `a job is only given back once the transfers outside of the queue are over`() {
    val job = startedJob(BUSY)
    jobKeeper.onDirect(1)
    assertNotNull(jobKeeper.onQueue(LONG_WAIT))
    assertEquals(0, job.handBacks)

    jobKeeper.onDirect(0)
    assertEquals(1, job.handBacks)
  }

  @Test
  fun `a job goes on in a long wait while the app is in front`() {
    jobKeeper.onAppOpened()
    val job = startedJob(LONG_WAIT)
    assertNotNull(jobKeeper.onQueue(LONG_WAIT))
    assertEquals(0, job.handBacks)

    jobKeeper.onAppLeft()
    jobKeeper.onQueue(LONG_WAIT)
    assertEquals(1, job.handBacks)
  }

  @Test
  fun `a service is never given back, it lets the phone sleep by itself`() {
    keeper.onQueue(BUSY)
    started(service, LONG_WAIT)

    assertNotNull(keeper.onQueue(LONG_WAIT))
    assertEquals(listOf(0, 1), listOf(service.stops, starts))
    assertFalse(service.shown.last().needsAwake)
  }

  // The network is back.

  @Test
  fun `with the app open a new job is asked for as soon as there is a network again`() {
    jobKeeper.onAppOpened()
    jobKeeper.onStopped(startedJob(BUSY))
    jobKeeper.onNetworkGained()

    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(1, jobs.size)
  }

  @Test
  fun `with the app open a stop that comes after the network is back holds nothing up`() {
    jobKeeper.onAppOpened()
    val job = startedJob(BUSY)
    jobKeeper.onNetworkGained()
    jobKeeper.onStopped(job, StopCause.LOST_NETWORK)

    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(1, jobs.size)
  }

  @Test
  fun `with the app open any other stop waits for the system`() {
    jobKeeper.onAppOpened()
    val job = startedJob(BUSY)
    jobKeeper.onNetworkGained()
    jobKeeper.onStopped(job, StopCause.OTHER)

    assertNull(jobKeeper.onQueue(BUSY))
  }

  @Test
  fun `with the app open a stop waits for a network newer than its job`() {
    jobKeeper.onAppOpened()
    jobKeeper.onNetworkGained()
    jobKeeper.onStopped(startedJob(BUSY), StopCause.LOST_NETWORK)

    assertNull(jobKeeper.onQueue(BUSY))
  }

  @Test
  fun `without the app the system starts the job again, not the network`() {
    jobKeeper.onAppOpened()
    jobKeeper.onAppLeft()
    jobKeeper.onStopped(startedJob(BUSY))
    jobKeeper.onNetworkGained()

    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(0, jobs.size)
  }

  // The user turned off long tasks in the background for the app: no job is ever accepted.

  @Test
  fun `without the right to any job the downloads run while the app is open`() {
    accepts = false
    isBarred = true
    jobKeeper.onAppOpened()

    assertNotNull(jobKeeper.onQueue(BUSY))
    assertNotNull(jobKeeper.onQueue(BUSY))
    assertEquals(1, jobs.size)
  }

  @Test
  fun `any other refusal makes the downloads wait, the app open or not`() {
    accepts = false
    jobKeeper.onAppOpened()

    assertNull(jobKeeper.onQueue(BUSY))
    assertFalse(jobKeeper.onAppLeft())
  }

  @Test
  fun `without the right to any job what runs stops as the app is left, and goes on after`() {
    accepts = false
    isBarred = true
    jobKeeper.onAppOpened()
    val permission = checkNotNull(jobKeeper.onQueue(BUSY))

    assertTrue(jobKeeper.onAppLeft())
    assertTrue(permission.interrupted)
    assertNull(jobKeeper.onQueue(BUSY))

    jobKeeper.onAppOpened()
    assertFalse(checkNotNull(jobKeeper.onQueue(BUSY)).interrupted)
  }

  @Test
  fun `once the right is back the next visit of the app asks for a job`() {
    accepts = false
    isBarred = true
    jobKeeper.onAppOpened()
    jobKeeper.onQueue(BUSY)
    jobKeeper.onAppLeft()

    accepts = true
    isBarred = false
    jobKeeper.onAppOpened()
    assertNull(jobKeeper.onQueue(BUSY))
    assertEquals(2, jobs.size)
    assertFalse(jobKeeper.onAppLeft())
  }

  @Test
  fun `with a job the downloads go on as the app is left`() {
    jobKeeper.onAppOpened()
    startedJob(BUSY)

    assertFalse(jobKeeper.onAppLeft())
    assertNotNull(jobKeeper.onQueue(BUSY))
  }
}
