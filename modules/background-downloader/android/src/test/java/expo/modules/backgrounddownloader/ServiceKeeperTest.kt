package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeService : ServiceKeeper.Service {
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
}
