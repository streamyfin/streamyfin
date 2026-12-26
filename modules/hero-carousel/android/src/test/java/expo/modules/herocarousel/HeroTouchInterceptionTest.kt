package expo.modules.herocarousel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HeroTouchInterceptionTest {
  private val touchSlop = 8f

  @Test
  fun actionDownImmediatelyDisallowsParentInterception() {
    val interception = HeroTouchInterception(touchSlop)
    assertTrue(interception.onDown(100f, 200f))
  }

  @Test
  fun movementWithinTouchSlopDoesNotDecideGesture() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)

    assertNull(interception.onMove(104f, 204f))
    assertNull(interception.onMove(108f, 208f))
  }

  @Test
  fun horizontalSwipePastSlopKeepsParentDisallowed() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)

    assertEquals(true, interception.onMove(120f, 202f))
  }

  // Slightly angled (~22 deg) horizontal swipes used to be stolen by
  // ReactSwipeRefreshLayout when dy crossed touchSlop before dx won.
  @Test
  fun angledHorizontalSwipeKeepsParentDisallowedEvenWhenDyExceedsSlop() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)

    assertEquals(true, interception.onMove(125f, 210f))
  }

  @Test
  fun exactDiagonalSwipeKeepsParentDisallowed() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)

    assertEquals(true, interception.onMove(112f, 212f))
  }

  @Test
  fun verticalDragPastSlopReleasesParentInterception() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)

    assertFalse(interception.onMove(102f, 215f)!!)
  }

  @Test
  fun subsequentMovesAfterHorizontalDecisionDoNotFlipDirection() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)

    assertEquals(true, interception.onMove(120f, 202f))
    assertNull(interception.onMove(120f, 400f))
  }

  @Test
  fun subsequentMovesAfterVerticalDecisionDoNotFlipDirection() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)

    assertEquals(false, interception.onMove(102f, 220f))
    assertNull(interception.onMove(300f, 220f))
  }

  @Test
  fun onlyAVerticalDecisionReleasesTheGestureToTheParent() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)
    assertFalse(interception.releasedToParent)

    interception.onMove(120f, 202f)
    assertFalse(interception.releasedToParent)

    interception.onDown(100f, 200f)
    interception.onMove(102f, 220f)
    assertTrue(interception.releasedToParent)
  }

  @Test
  fun theNextGestureStartsUnreleased() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)
    interception.onMove(102f, 220f)
    interception.onUpOrCancel()
    assertFalse(interception.releasedToParent)

    interception.onDown(100f, 200f)
    interception.onMove(102f, 220f)
    interception.onDown(100f, 200f)
    assertFalse(interception.releasedToParent)
  }

  @Test
  fun upOrCancelResetsDecisionState() {
    val interception = HeroTouchInterception(touchSlop)
    interception.onDown(100f, 200f)
    assertEquals(true, interception.onMove(120f, 202f))
    interception.onUpOrCancel()

    // Proves onUpOrCancel() itself clears gestureDecided even before a new onDown().
    assertEquals(false, interception.onMove(102f, 220f))

    interception.onUpOrCancel()
    assertTrue(interception.onDown(100f, 200f))
    assertEquals(false, interception.onMove(102f, 220f))
  }
}
