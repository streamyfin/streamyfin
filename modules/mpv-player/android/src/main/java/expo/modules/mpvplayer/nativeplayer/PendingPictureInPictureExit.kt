package expo.modules.mpvplayer.nativeplayer

import android.app.Activity
import androidx.activity.ComponentActivity
import androidx.annotation.MainThread
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.util.Consumer
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import java.lang.ref.WeakReference
import java.util.WeakHashMap

/** Android can finish automatic PiP entry after the player that armed it is gone. */
internal class PendingPictureInPictureExit private constructor(private val activity: ComponentActivity) :
    Consumer<PictureInPictureModeChangedInfo>, DefaultLifecycleObserver {
    companion object {
        private val pending = WeakHashMap<Activity, WeakReference<PendingPictureInPictureExit>>()

        @MainThread
        fun watch(activity: ComponentActivity) {
            cancel(activity)
            val exit = PendingPictureInPictureExit(activity)
            pending[activity] = WeakReference(exit)
            activity.addOnPictureInPictureModeChangedListener(exit)
            activity.lifecycle.addObserver(exit)
            exit.watching = true
        }

        @MainThread
        fun cancel(activity: Activity) {
            val exit = pending.remove(activity)?.get() ?: return
            exit.activity.removeOnPictureInPictureModeChangedListener(exit)
            exit.activity.lifecycle.removeObserver(exit)
        }
    }

    private var watching = false

    override fun accept(value: PictureInPictureModeChangedInfo) {
        if (!value.isInPictureInPictureMode || pending[activity]?.get() !== this) return
        cancel(activity)
        activity.moveTaskToBack(false)
    }

    override fun onResume(owner: LifecycleOwner) {
        // Adding an observer to a resumed activity replays its current state.
        if (watching) cancel(activity)
    }

    override fun onDestroy(owner: LifecycleOwner) = cancel(activity)
}
