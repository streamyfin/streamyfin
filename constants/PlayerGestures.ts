/**
 * How far a finger travels, in points, before its touch on the JS player is a
 * gesture: no longer a tap, nor a hold.
 */
export const GESTURE_START_DISTANCE = 8;

/**
 * How far sideways it goes, in points, before the gesture is a swipe that
 * skips. More than the start distance, so a drag that slips sideways first can
 * still become one.
 */
export const HORIZONTAL_GESTURE_DISTANCE = 10;
