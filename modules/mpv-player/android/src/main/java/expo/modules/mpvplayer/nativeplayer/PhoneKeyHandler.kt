package expo.modules.mpvplayer.nativeplayer

import android.view.KeyEvent

internal fun handlePhoneBack(
    viewModel: PlayerViewModel,
    onExitRequested: () -> Unit
) {
    when {
        viewModel.showSyncPlayQueue -> viewModel.closeSyncPlayQueue()
        viewModel.showSubtitleScaleOverlay -> {
            viewModel.showSubtitleScaleOverlay = false
            viewModel.scheduleAutoHide()
        }
        viewModel.showTechnicalInfo -> viewModel.showTechnicalInfo = false
        else -> onExitRequested()
    }
}

/**
 * Keys of a keyboard on a phone, a tablet or a Chromebook, as the JS player
 * had them: Space plays or pauses, Left and Right skip by the rewind and
 * forward lengths, Back closes an open panel, then the player.
 * The TV has its own handler: there the arrows move the focus.
 */
class PhoneKeyHandler(
    private val viewModel: PlayerViewModel,
    private val onExitRequested: () -> Unit
) {
    fun handleBack() = handlePhoneBack(viewModel, onExitRequested)

    fun intercept(event: KeyEvent): Boolean {
        val keyCode = event.keyCode
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (event.action != KeyEvent.ACTION_UP) return false
            handleBack()
            return true
        }

        val action: () -> Unit = when (keyCode) {
            KeyEvent.KEYCODE_SPACE -> viewModel::togglePlayPause
            KeyEvent.KEYCODE_DPAD_LEFT -> { { viewModel.seekBy(-viewModel.uiOptions.seekBackwardSec) } }
            KeyEvent.KEYCODE_DPAD_RIGHT -> { { viewModel.seekBy(viewModel.uiOptions.seekForwardSec) } }
            else -> return false
        }
        if (!event.hasNoModifiers() || overlaysBlockKeys()) return false
        if ((keyCode == KeyEvent.KEYCODE_DPAD_LEFT || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) &&
            (viewModel.showSubtitleScaleOverlay || !viewModel.isReadyToSeek || viewModel.streamDuration <= 0.0)
        ) return false
        // One press, one action: a held key's repeats are swallowed.
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) action()
        return true
    }

    // Nothing may resume or move playback under a prompt or modal panel,
    // through the controls lock, or against a finger's scrub.
    private fun overlaysBlockKeys(): Boolean =
        viewModel.showStillWatching || viewModel.showEpisodeList ||
            viewModel.showSubtitleSearch || viewModel.showSyncPlayQueue ||
            viewModel.showTechnicalInfo || viewModel.controlsLocked ||
            viewModel.isScrubbing || viewModel.errorMessage != null
}
