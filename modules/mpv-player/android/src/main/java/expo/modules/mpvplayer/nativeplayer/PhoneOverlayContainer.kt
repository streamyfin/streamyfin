package expo.modules.mpvplayer.nativeplayer

import android.content.Context
import android.view.KeyEvent
import android.view.View
import android.view.ViewTreeObserver
import android.widget.FrameLayout

/**
 * The phone player's root view, which hears the keyboard (PhoneKeyHandler) whatever holds the
 * focus. A key listener on this view alone stopped hearing it once the focus moved: Down or Tab
 * takes it to a control, and a focused control that leaves the screen hands it to the app's
 * screen behind the player.
 */
class PhoneOverlayContainer(
    context: Context,
    private val keyHandler: PhoneKeyHandler
) : FrameLayout(context) {

    // The screen behind the player has nothing to do with the keys, and no focus at all hears none.
    private val focusKeeper = ViewTreeObserver.OnGlobalFocusChangeListener { _, newFocus ->
        if (newFocus == null || !contains(newFocus)) requestFocus()
    }

    init {
        isFocusable = true
        isFocusableInTouchMode = true
    }

    // The focused control first, so a slider keeps its arrows; what it leaves goes to the player.
    override fun dispatchKeyEvent(event: KeyEvent): Boolean =
        super.dispatchKeyEvent(event) || keyHandler.intercept(event)

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        viewTreeObserver.addOnGlobalFocusChangeListener(focusKeeper)
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnGlobalFocusChangeListener(focusKeeper)
        super.onDetachedFromWindow()
    }

    private fun contains(view: View): Boolean {
        var current: View? = view
        while (current != null) {
            if (current === this) return true
            current = current.parent as? View
        }
        return false
    }
}
