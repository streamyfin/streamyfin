package expo.modules.mpvplayer.nativeplayer

/**
 * Decides when the window's display mode has settled after a refresh-rate switch, so the stream loads on the mode it
 * plays on rather than the one it is leaving.
 *
 * Changing `preferredDisplayModeId` is not synchronous: the window manager applies the new mode a few frames later,
 * and on a TV box the HDMI link then renegotiates (avmute, HDCP restart, the HDMI audio output torn down and
 * reopened). Loading in the meantime builds the video decoder and the raw E-AC3 output while the link is being
 * renegotiated, and a skip landing in that window is the case where audio and video came back apart.
 *
 * The signal is `Display.getMode().modeId`, which reports the framework's apply — not the vendor's HDMI TX
 * renegotiation, which is kernel state the public API does not expose. The wait is bounded: a refused or slow switch
 * must never hold playback, so [State.GAVE_UP] lets the caller load anyway.
 */
internal class DisplayModeSettle(
    private val requestedModeId: Int,
    private val timeoutMs: Long,
) {
    internal enum class State { WAITING, SETTLED, GAVE_UP }

    /**
     * What to do now: [State.SETTLED] once the display reports the mode that was asked for, [State.GAVE_UP] once
     * [timeoutMs] has elapsed without it, [State.WAITING] in between. A display that reports no mode at all (gone, or
     * no activity to ask) waits out the timeout rather than settling on nothing.
     */
    fun state(currentModeId: Int?, elapsedMs: Long): State = when {
        currentModeId == requestedModeId -> State.SETTLED
        elapsedMs >= timeoutMs -> State.GAVE_UP
        else -> State.WAITING
    }
}
