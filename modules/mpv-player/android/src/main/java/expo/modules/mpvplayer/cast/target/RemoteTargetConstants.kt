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
    // The connected TV's panel, a little airier than the list (Gauvain, 09/12): the space added above it under the
    // sheet's handle, between its rows, and from the TV's name to the first row, in dp. iOS: the same names.
    const val CONNECTED_TOP_EXTRA_DP = 8
    const val CONNECTED_ROW_GAP_DP = 14
    const val CONNECTED_HEADER_GAP_DP = 20
}
