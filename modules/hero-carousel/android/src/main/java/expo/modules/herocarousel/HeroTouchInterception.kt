package expo.modules.herocarousel

import kotlin.math.abs

/**
 * Tracks a single touch gesture to decide whether the parent vertical scroll
 * container (`ReactSwipeRefreshLayout` / `ReactScrollView`) may intercept it.
 *
 * Follows ViewPager2's `NestedScrollableHost` pattern: claim the gesture
 * immediately on down so a parent that checks only vertical slop cannot
 * preemptively steal an angled horizontal swipe, then release it once movement
 * past [touchSlop] proves vertical intent.
 */
internal class HeroTouchInterception(private val touchSlop: Float) {
  private var downX = 0f
  private var downY = 0f
  private var gestureDecided = false

  /** True once the current gesture has been handed to the parent as vertical. */
  var releasedToParent = false
    private set

  fun onDown(x: Float, y: Float): Boolean {
    downX = x
    downY = y
    gestureDecided = false
    releasedToParent = false
    return true
  }

  /**
   * Evaluates movement past [touchSlop] once per gesture. Returns `false` to
   * release parent interception when vertical movement dominates (`dy > dx`),
   * `true` to keep disallowing when horizontal movement dominates (`dx >= dy`),
   * or `null` when still within [touchSlop] or already decided.
   */
  fun onMove(x: Float, y: Float): Boolean? {
    if (gestureDecided) return null
    val dx = abs(x - downX)
    val dy = abs(y - downY)
    if (dx > touchSlop || dy > touchSlop) {
      gestureDecided = true
      releasedToParent = dy > dx
      return !releasedToParent
    }
    return null
  }

  fun onUpOrCancel() {
    gestureDecided = false
    releasedToParent = false
  }
}
