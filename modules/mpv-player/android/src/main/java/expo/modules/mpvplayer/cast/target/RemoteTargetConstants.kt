package expo.modules.mpvplayer.cast.target

/** The fake receivers' pace (FakeCastDevices), and the output sheet's timings and sizes. */
object RemoteTargetConstants {
    // Long enough for a tier 1 flow to see each state.
    const val FAKE_CONNECT_DELAY_MS = 600L
    const val FAKE_END_DELAY_MS = 300L
    // How long a fake receiver takes to report back the volume it was set to, as a real one does.
    const val FAKE_VOLUME_ECHO_MS = 100L

    // MediaRouter ends an active scan 30 s after it was asked for: asked again before then, it goes on while the sheet
    // looks for receivers.
    const val ACTIVE_SCAN_RENEW_MS = 20_000L
    // How long a connection may go without an answer before the hub gives it up. Connections took 2.5 to 3.2 s on the
    // bench (02/12); past the 20 s the iOS port may wait for a receiver to show again, and a Play's own wait.
    const val CONNECT_TIMEOUT_MS = 30_000L
    // How long a Stop waits for the receiver to report the stop of its media before it closes the receiver app anyway.
    // The server had that stop 2.2 to 3.4 s after the media stop on both TVs (bench, 15/12), plus a slow server's margin.
    const val RECEIVER_STOP_WAIT_MS = 6_000L
    // How long a switch to a Play On device waits for the Cast session to end before it is given up, the stop's own
    // wait on top: nothing promises the SDK reports that end. The iOS port's.
    const val SESSION_END_WAIT_MS = 10_000L
    // The sheet says no receiver was found after this long without one.
    const val OUTPUT_SEARCH_TIMEOUT_MS = 10_000L
    // A released slider keeps the level it sent this long at most, waiting for the receiver's echo.
    const val VOLUME_SETTLE_MS = 1_000L
    // A slider left still this long counts as released: the system can take a touch back without the slider
    // hearing its end (a slow drag in the iOS sheet, 04/11).
    const val VOLUME_DRAG_REST_MS = 600L
    // How close the echo must come to the level sent: one step of the Cast route on Android (1 of 20).
    const val VOLUME_ECHO_TOLERANCE = 0.05
    // From this width the sheet opens as a popover (tablets, foldables, landscape phones).
    const val REGULAR_WIDTH_DP = 600
    // The popover's width at most, and its margin to the window's edges (half of it to the button), in dp.
    const val POPOVER_MAX_WIDTH_DP = 380
    const val POPOVER_MARGIN_DP = 16
}
