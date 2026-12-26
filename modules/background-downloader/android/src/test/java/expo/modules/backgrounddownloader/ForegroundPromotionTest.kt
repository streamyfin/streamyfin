package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForegroundPromotionTest {
  private var promotions = 0
  private var demotions = 0
  private var systemAllows = true

  private val foreground = ForegroundPromotion(
    promote = {
      promotions++
      systemAllows
    },
    demote = { demotions++ }
  )

  // Sentry REACT-NATIVE-9V: a start command that returned without calling startForeground()
  // killed the process. Each one is a separate promise to the system, so each one is answered.
  @Test
  fun answersEveryStartCommand() {
    assertTrue(foreground.onStartCommand())
    assertTrue(foreground.onStartCommand())

    assertEquals(2, promotions)
  }

  @Test
  fun answersAStartCommandThatArrivesAfterItLeft() {
    foreground.onStartCommand()
    foreground.leave()

    assertTrue(foreground.onStartCommand())

    assertEquals(2, promotions)
  }

  // The refusal is only known by asking: the call that throws is also the one that settles
  // the start with the system, so it cannot be skipped on a guess.
  @Test
  fun asksTheSystemBeforeReportingARefusal() {
    systemAllows = false

    assertFalse(foreground.onStartCommand())

    assertEquals(1, promotions)
  }

  @Test
  fun leavesTheForegroundOnce() {
    foreground.onStartCommand()
    foreground.leave()
    foreground.leave()

    assertEquals(1, demotions)
  }

  @Test
  fun doesNotLeaveAForegroundItNeverHad() {
    foreground.leave()

    assertEquals(0, demotions)
  }

  // Android 15+ refuses a repeat startForeground() for a dataSync service once the app is in
  // the background. The first promotion still stands: the service keeps running, and leaves
  // the foreground when the downloads end.
  @Test
  fun keepsAnEarlierPromotionWhenALaterStartIsRefused() {
    foreground.onStartCommand()
    systemAllows = false

    assertTrue(foreground.onStartCommand())
    foreground.leave()

    assertEquals(1, demotions)
  }

  @Test
  fun aRefusalAfterItLeftIsARefusal() {
    foreground.onStartCommand()
    foreground.leave()
    systemAllows = false

    assertFalse(foreground.onStartCommand())
  }
}
