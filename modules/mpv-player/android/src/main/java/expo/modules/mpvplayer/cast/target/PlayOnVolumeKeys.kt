package expo.modules.mpvplayer.cast.target

import android.view.KeyEvent
import expo.modules.mpvplayer.nativeplayer.PlayerConstants

/**
 * A Cast receiver's volume keys are the SDK's; a Play On device's level is set from here, the keys taken from the
 * phone's own volume. False for a key left to the system.
 */
internal fun playOnVolumeKey(hub: RemoteTargetHub, event: KeyEvent): Boolean {
    val step = when (event.keyCode) {
        KeyEvent.KEYCODE_VOLUME_UP -> PlayerConstants.PLAY_ON_VOLUME_STEP
        KeyEvent.KEYCODE_VOLUME_DOWN -> -PlayerConstants.PLAY_ON_VOLUME_STEP
        else -> return false
    }
    val session = hub.snapshot
    val level = session.volume ?: return false
    if (session.target?.kind != TargetDevice.KIND_PLAYON || !session.target.volume) return false
    if (event.action == KeyEvent.ACTION_DOWN) hub.setVolume(level + step)
    return true
}
