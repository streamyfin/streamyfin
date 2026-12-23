package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeService(override val allowsMetered: Boolean = true) : ServiceKeeper.Service {
  val shown = mutableListOf<ServiceNeed>()
  var stops = 0

  override fun show(need: ServiceNeed) {
    shown += need
  }
  override fun stop() {
    stops++
  }
}

private val BUSY = QueueStatus(goesOnAlone = true, needsAwake = true)
private val BUSY_ON_WIFI = BUSY.copy(allowsMetered = false)
private val IDLE = QueueStatus()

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
    assertTrue(keeper.onQueue(BUSY))
    assertTrue(keeper.onDirect(1))
    started(service, BUSY)
    assertTrue(keeper.onQueue(BUSY))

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
    assertFalse(keeper.onQueue(BUSY))
    assertFalse(keeper.onQueue(BUSY))
    assertEquals(1, starts)

    accepts = true
    keeper.allow()
    assertTrue(keeper.onQueue(BUSY))
    assertEquals(2, starts)
  }

  @Test
  fun `a service that may not come to the foreground is stopped, and nothing more starts`() {
    keeper.onQueue(BUSY)
    keeper.onStarted(service, promoted = false)

    assertEquals(1, service.stops)
    assertFalse(keeper.onQueue(BUSY))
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
  private val jobKeeper = ServiceKeeper(isHeldToNetwork = true) { allowsMetered ->
    jobs += allowsMetered
    accepts
  }

  /** What onStartJob does. */
  private fun startedJob(status: QueueStatus, allowsMetered: Boolean = true): FakeService =
    FakeService(allowsMetered).also {
      jobKeeper.onStarted(it, promoted = true)
      jobKeeper.onQueue(status)
    }

  @Test
  fun `after a job that the system stopped nothing runs until the system starts the next`() {
    jobKeeper.onQueue(BUSY)
    val job = startedJob(BUSY)
    assertTrue(jobKeeper.onStopped(job))

    assertFalse(jobKeeper.onQueue(BUSY))
    assertEquals(0, job.stops)
    assertEquals(1, jobs.size)

    val next = startedJob(BUSY)
    assertTrue(jobKeeper.onQueue(BUSY))
    assertEquals(2, next.shown.size)
    assertEquals(1, jobs.size)
  }

  @Test
  fun `the app in front does not wait for the system to start a stopped job again`() {
    jobKeeper.onStopped(startedJob(BUSY))
    jobKeeper.allow()

    assertTrue(jobKeeper.onQueue(BUSY))
    assertEquals(1, jobs.size)
  }

  @Test
  fun `a job that was over when the system stopped it holds nothing back`() {
    val job = startedJob(BUSY)
    jobKeeper.onQueue(IDLE)

    assertFalse(jobKeeper.onStopped(job))
    assertTrue(jobKeeper.onQueue(BUSY))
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
  fun `work that may use mobile data replaces a job for Wi-Fi only, which goes on until then`() {
    val job = startedJob(BUSY_ON_WIFI, allowsMetered = false)
    assertTrue(jobKeeper.onQueue(BUSY))
    assertTrue(jobKeeper.onQueue(BUSY))
    assertEquals(listOf(true), jobs)

    // The system stops the first one because of the second: the transfer goes on.
    assertFalse(jobKeeper.onStopped(job))
    assertEquals(0, job.stops)
    assertTrue(jobKeeper.onQueue(BUSY))

    startedJob(BUSY)
    assertEquals(listOf(true), jobs)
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
    assertTrue(jobKeeper.onQueue(BUSY))
    assertTrue(jobKeeper.onQueue(BUSY))
    assertEquals(1, jobs.size)
    assertEquals(3, job.shown.size)

    accepts = true
    jobKeeper.allow()
    jobKeeper.onQueue(BUSY)
    assertEquals(2, jobs.size)
  }

  @Test
  fun `work for Wi-Fi only leaves a job that may use mobile data`() {
    val job = startedJob(BUSY)
    jobKeeper.onQueue(BUSY_ON_WIFI)

    assertTrue(jobs.isEmpty())
    assertEquals(2, job.shown.size)
  }
}
