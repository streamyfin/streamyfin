package expo.modules.mpvplayer.nativeplayer

object PlayerConstants {
    val SUBTITLE_SCALE_PRESETS = listOf(0.1, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0)
    val SYNC_OFFSET_PRESETS = listOf(-5.0, -2.0, -1.0, -0.5, -0.25, 0.0, 0.25, 0.5, 1.0, 2.0, 5.0)
    val VOLUME_BOOST_PRESETS = listOf(100, 125, 150, 200)
    val SLEEP_TIMER_PRESET_MINUTES = listOf(15, 30, 45, 60, 90, 120)
    val SPEED_PRESETS = listOf(0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0)

    const val AUTO_HIDE_DELAY_MS = 4000L
    /** A group Unpause closer to the decoder than this plays without seeking. Same value as iOS. */
    const val SYNC_PLAY_UNPAUSE_SEEK_TOLERANCE_SEC = 0.1
    /**
     * How long a resumed film may show nothing while mpv decodes to its exact position, before it
     * starts on the keyframe before it instead.
     */
    const val EXACT_START_FALLBACK_MS = 3000L
    const val MENU_AUTO_HIDE_DELAY_MS = 15000L
    const val CHAPTER_RESTART_THRESHOLD_SEC = 3.0
    const val VERTICAL_DRAG_RANGE_DP = 280f
    /**
     * Height of the strip at the top and at the bottom of the gesture plane
     * where a drag is left to the system. The status bar, the notification
     * shade and the navigation bar are pulled in from those edges, and the
     * player gets the same swipe: without the strip it changed the volume or
     * the brightness on the way. One minimum touch target, which a finger
     * coming in over the bezel lands well inside.
     */
    const val EDGE_DRAG_DEAD_ZONE_DP = 48f
    const val PINCH_ZOOM_IN_THRESHOLD = 1.12f
    const val PINCH_ZOOM_OUT_THRESHOLD = 0.88f
    const val HOLD_SPEED_ENGAGE_DELAY_MS = 500L
    const val ECHO_SUPPRESSION_WINDOW_MS = 500L
    const val TV_SEEK_FEEDBACK_DURATION_MS = 2500L
    const val TV_SCRUB_ACCEL_REPEATS_PER_STEP = 4
    const val TV_SCRUB_ACCEL_MAX_MULTIPLIER = 12.0

    // Uniform scale for the whole TV chrome, applied as a LocalDensity
    // override at the TvPlayerScreen root — the dp/sp values in the ui/tv
    // composables were authored too large for a 10-foot layout.
    const val TV_CHROME_SCALE = 0.7f

    // The fake remote engine (tests, debug probe): how long its "TV" takes to load, how long each of its items
    // lasts, and the item id whose load it fails, as a receiver the account cannot play on. iOS:
    // PlayerConstants.fakeRemoteLoadMs, fakeRemoteItemSec and fakeRemoteFailId.
    const val FAKE_REMOTE_LOAD_MS = 600L
    const val FAKE_REMOTE_ITEM_SEC = 120.0
    const val FAKE_REMOTE_FAIL_ID = "fake-fail"

    // The remote player's layout (RemoteLayout, RemoteMetrics), by size class and never by device model. A
    // window shorter than REMOTE_COMPACT_HEIGHT_DP is couched (at least REMOTE_COUCHED_MIN_WIDTH_DP wide);
    // otherwise one at least REMOTE_WIDE_MIN_WIDTH_DP wide, and wider than tall, puts the artwork beside the
    // controls. iOS: the same numbers in points, PlayerConstants.remote*.
    const val REMOTE_COMPACT_HEIGHT_DP = 480.0
    const val REMOTE_WIDE_MIN_WIDTH_DP = 600.0
    // A short window narrower than this stands upright instead of couched: couched, the column beside the
    // artwork (half of what the side margins and the gutter leave, RemoteMetrics.besideWidth) would be narrower
    // than the five transport buttons with no gap between them (RemoteLayoutTest.theCouchedColumnHoldsTheTransport).
    const val REMOTE_COUCHED_MIN_WIDTH_DP = 592.0
    // The artwork takes what the rest leaves, between these two; it gives up its height before anything else.
    // Upright, the maximum grows with the window, to this share of its width when that is more, so a tablet's
    // artwork is as large a part of its screen as a phone's: a phone's margins leave it 87 to 89 %, under 420, so no
    // phone changes. iOS: PlayerConstants.remotePortraitArtworkMaxShare.
    const val REMOTE_ARTWORK_MIN_DP = 96.0
    const val REMOTE_ARTWORK_MAX_DP = 420.0
    const val REMOTE_PORTRAIT_ARTWORK_MAX_SHARE = 0.9
    const val REMOTE_HORIZONTAL_PADDING_DP = 24.0
    // The remote screen draws the technical info panel within the artwork, this far from its edges.
    // iOS: PlayerConstants.remoteTechnicalInfoInset.
    const val REMOTE_TECHNICAL_INFO_INSET_DP = 8.0
    // Under this much artwork, at the text's scale, the card has no room for its title and five lines: it goes to the
    // middle of the screen (TechnicalInfoPlace). iOS: PlayerConstants.remoteTechnicalInfoMinArtworkWidth and Height.
    const val REMOTE_TECHNICAL_INFO_MIN_ARTWORK_WIDTH_DP = 200.0
    const val REMOTE_TECHNICAL_INFO_MIN_ARTWORK_HEIGHT_DP = 160.0
    // The technical info panel's width, the local player's and, at most, the remote screen's card over its artwork.
    // iOS: PlayerConstants.remoteTechnicalInfoMaxWidth (its local panel has its own).
    const val TECHNICAL_INFO_WIDTH_DP = 320.0
    // On the remote card, the label's share of a line; the value takes the rest.
    // iOS: PlayerConstants.remoteTechnicalInfoLabelShare.
    const val REMOTE_TECHNICAL_INFO_LABEL_SHARE = 0.4
    // A remote control the TV's state leaves inactive (reconnecting, nothing loaded) is drawn at this opacity.
    // iOS: PlayerConstants.remoteInertOpacity.
    const val REMOTE_INERT_ALPHA = 0.4f
    // The segment skip's band across the bottom of the remote artwork, at least this tall.
    // iOS: PlayerConstants.remoteSkipBannerHeight.
    const val REMOTE_SKIP_BANNER_HEIGHT_DP = 44
    // A failure said on the image: a veil this dark over it, the image blurred under it from Android 12 (the veil
    // alone keeps the text readable before), the message in its middle and Play here under it in a white capsule. An
    // image smaller than this has no room for them: a panel as wide as the image's place says it instead. A
    // message past its lines shrinks, never under its size at 100 % (RemoteFailureLayout.messageMinShare). Text in sp. iOS: PlayerConstants.remoteFailure*.
    const val REMOTE_FAILURE_VEIL_MIN_WIDTH_DP = 280.0
    const val REMOTE_FAILURE_VEIL_MIN_HEIGHT_DP = 220.0
    const val REMOTE_FAILURE_VEIL_ALPHA = 0.62f
    const val REMOTE_FAILURE_BLUR_RADIUS_DP = 7
    const val REMOTE_FAILURE_VEIL_GAP_DP = 16
    const val REMOTE_FAILURE_MESSAGE_SP = 17
    const val REMOTE_FAILURE_MESSAGE_LINE_SP = 22
    const val REMOTE_FAILURE_MESSAGE_MAX_LINES = 3
    const val REMOTE_FAILURE_MESSAGE_MAX_WIDTH_DP = 300
    const val REMOTE_FAILURE_PANEL_ALPHA = 0.85f
    const val REMOTE_FAILURE_PANEL_RADIUS_DP = 14
    const val REMOTE_FAILURE_PANEL_PADDING_DP = 12
    const val REMOTE_FAILURE_PANEL_GAP_DP = 10
    const val REMOTE_FAILURE_PANEL_MESSAGE_SP = 15
    const val REMOTE_FAILURE_PANEL_MESSAGE_LINE_SP = 20
    const val REMOTE_FAILURE_PANEL_MESSAGE_MAX_LINES = 3
    // Play here's capsule, at least the small button's height: its corners, its margins, the gap after the triangle,
    // and its label, which shrinks on one line down to the minimum before it wraps to REMOTE_PLAY_HERE_MAX_LINES.
    // iOS: PlayerConstants.remotePlayHere*.
    const val REMOTE_PLAY_HERE_RADIUS_DP = 24
    const val REMOTE_PLAY_HERE_START_DP = 18
    const val REMOTE_PLAY_HERE_END_DP = 22
    const val REMOTE_PLAY_HERE_ICON_GAP_DP = 9
    const val REMOTE_PLAY_HERE_LABEL_SP = 16
    const val REMOTE_PLAY_HERE_LABEL_MIN_SP = 8
    const val REMOTE_PLAY_HERE_MAX_LINES = 2
    // The Continue pill under the next episode, at least the small button's height, and Play here's capsule on the
    // panel: white at this opacity. iOS: PlayerConstants.remotePlayHereFillOpacity.
    const val REMOTE_PLAY_HERE_FILL_ALPHA = 0.18f
    // The next episode's card at the end of the list the TV got: its 16:9 image is this wide.
    // iOS: PlayerConstants.remoteNextUpImageWidth.
    const val REMOTE_NEXT_UP_IMAGE_WIDTH_DP = 112.0
    // Wide, the artwork's share of the width, beside the column.
    const val REMOTE_WIDE_ARTWORK_FRACTION = 0.45
    // Couched, the image and the column are two equal halves between the side margins, this far apart, down to the
    // minimum in a window too narrow for the five transport buttons (RemoteMetrics.landscapeGutter); the image
    // keeps this inset above and below in the band under the top bar. iOS: PlayerConstants.remoteLandscapeGutter,
    // remoteLandscapeGutterMin, remoteLandscapeArtworkInset.
    const val REMOTE_LANDSCAPE_GUTTER_DP = 24.0
    const val REMOTE_LANDSCAPE_GUTTER_MIN_DP = 8.0
    const val REMOTE_LANDSCAPE_ARTWORK_INSET_DP = 16.0
    // The air the top bar's end buttons have in their boxes, on the margin's side: the chevron's 32 icon in
    // its 48 box with the drawing's own 8; the dots of "more"; a track button's 22 icon. The bar reaches past the
    // margins by as much, so the ink meets them. iOS: PlayerConstants.remoteChevronInkInset and the two others.
    const val REMOTE_CHEVRON_INK_INSET_DP = 16.0
    const val REMOTE_MORE_INK_INSET_DP = 22.0
    const val REMOTE_TRACK_BUTTON_INK_INSET_DP = 13.0
    // The share of the remote title's size its capitals stand above the baseline (Roboto's cap height): couched, the
    // title's capitals start level with the image's top. iOS reads its font's capHeight.
    const val REMOTE_TITLE_CAP_HEIGHT_EM = 0.711
    // What the rest of the screen takes upright: the part that keeps its size (buttons, the bar's track, gaps) and
    // the text, counted one line each at the font scale asked for. Measured at the probe on a 1080x2400 phone with
    // every slot filled, at font scales 1 and 1.3 (RemoteLayoutTest.theUprightChromeMatchesTheMeasuredScreen);
    // taller than iOS's 305 + 73 (Compose line heights).
    // Then +16 for the transport's two wider gaps (REMOTE_TRANSPORT_SLOT_GAP_DP, 09/12), fixed in dp, and +8 for the
    // header and the bottom row at the small button's 48.
    const val REMOTE_PORTRAIT_FIXED_DP = 350.0
    const val REMOTE_PORTRAIT_TEXT_DP = 83.0

    /** The remote transport (RemoteTransport): the chrome's three button sizes, and the gap between them,
     *  narrower upright so five buttons fit a phone's width. The small one is Android's 48 touch target, where
     *  iOS has its own 44. */
    const val REMOTE_BUTTON_SMALL_DP = 48.0
    const val REMOTE_BUTTON_MEDIUM_DP = 52.0
    const val REMOTE_BUTTON_PLAY_DP = 68.0
    const val REMOTE_TRANSPORT_GAP_PORTRAIT_DP = 20.0
    const val REMOTE_TRANSPORT_GAP_DP = 28.0
    /** The remote screen's column: the gap between two slots, and the wider one above and below the transport, which
     *  keeps the pause and skip buttons a little apart from the bar's times and the TV's row (Gauvain, 09/12).
     *  iOS: PlayerConstants.remoteSlotGap, remoteTransportSlotGap. */
    const val REMOTE_SLOT_GAP_DP = 16.0
    const val REMOTE_TRANSPORT_SLOT_GAP_DP = 24.0
    /** The trickplay bubble's height over the bar: the local player's, and the remote screen's, a little larger
     *  (Gauvain, 09/12). iOS: PlayerConstants.trickplayBubbleHeight, remoteTrickplayBubbleHeight. */
    const val TRICKPLAY_BUBBLE_HEIGHT_DP = 84.0
    const val REMOTE_TRICKPLAY_BUBBLE_HEIGHT_DP = 100.0

    /** What is active or connected on the remote screen (the TV's name, subtitles on, the current episode, the
     *  chosen track), ARGB: a light violet, 6:1 on the screen's darkest tones where the app's violet gives 2.2. */
    const val REMOTE_ACTIVE_COLOR = 0xFFC9A7FB

    /** The remote screen's background with no tint from JS, ARGB (constants/RemotePlayer.ts REMOTE_TINT_NEUTRAL),
     *  how long a new tint takes to fade in (REMOTE_TINT_FADE_MS), and the share of the height where the gradient
     *  reaches its bottom color, which then holds to the bottom edge. */
    const val REMOTE_TINT_NEUTRAL_TOP = 0xFF342E3D
    const val REMOTE_TINT_NEUTRAL_BOTTOM = 0xFF1F1927
    const val REMOTE_TINT_FADE_MS = 300
    const val REMOTE_TINT_GRADIENT_END = 0.66f

    /** A drag down closes the remote screen like the chevron once it covers this share of the screen's height, or
     *  ends faster than this many dp per second (RemoteGestures). iOS: remoteDismissDrag*, the same numbers. */
    const val REMOTE_DISMISS_DRAG_FRACTION = 0.25
    const val REMOTE_DISMISS_VELOCITY_DP = 1200.0

    /** How long the TV's level stays on the remote screen after it changes, restarted by the next change
     *  (VolumeIndicatorModel). iOS: remoteVolumeIndicatorDuration, the same duration. */
    const val REMOTE_VOLUME_INDICATOR_MS = 1500L

    /** The relay engine (RelayEngine) keeps the target of a seek until the audio session publishes a position this
     *  close to it, or this long has passed: more than the second between two positions, so one sent before the seek
     *  never brings the bar back. iOS: PlayerConstants.relaySeekSettleSec, relaySeekHoldMs. */
    const val RELAY_SEEK_SETTLE_SEC = 0.5
    const val RELAY_SEEK_HOLD_MS = 2000L
    // A Play On device may report only every 5 s, the server moving its position on by one each second between:
    // wider than the relay's, whose session answers at once.
    const val PLAY_ON_SEEK_SETTLE_SEC = 5.0
    const val PLAY_ON_SEEK_HOLD_MS = 8000L
    // JS answers a load within 30 s.
    const val PLAY_ON_LOAD_TIMEOUT_MS = 35_000L
    // One press of a volume key, as one step of a Cast receiver's 20.
    const val PLAY_ON_VOLUME_STEP = 0.05
    // How long JS may take to say a level asked of the device back. Past this, what it says is the device's own.
    const val PLAY_ON_VOLUME_ECHO_MS = 1000L

    /** How long a load lasts before the audio screen shows it, the bar greyed and the ring in play (LoadingDelay): the
     *  next track of a queue takes up to 370 ms on a TV, measured, and is no load to show.
     *  iOS: PlayerConstants.audioLoadingDelayMs. */
    const val AUDIO_LOADING_DELAY_MS = 500L

    // What TalkBack reads again on its own, a change under its cursor being read out: its voice pauses a book, so what
    // changes with that pause, or each second, never let the book move on. iOS has none: VoiceOver takes no sound.
    /** How long a pause nobody asked for here lasts before the play button is named after it: longer than a voice
     *  naming the button. */
    const val SPOKEN_PAUSE_DELAY_MS = 3_000L
    /** Under TalkBack's cursor, the bar says a new time after this much playback, or at once past a jump: less than the
     *  shortest skip (5 s), more than the step between a position shown and the next one reported. */
    const val SPOKEN_POSITION_STEP_SEC = 60.0
    const val SPOKEN_POSITION_JUMP_SEC = 4.0
    /** How often a time held under TalkBack's cursor looks whether the cursor left. */
    const val SPOKEN_CURSOR_CHECK_MS = 250L

    // The audio screen's own places. Twins: audio* in PlayerConstants.swift.
    /** Between the titles and the heart on their right. */
    const val AUDIO_TRAILING_GAP_DP = 8
    /** The sleep timer's time left, in the room of the dot under the moon: at any text size it stays in this height. */
    const val AUDIO_TIMER_LABEL_SP = 11
    const val AUDIO_TIMER_LABEL_HEIGHT_DP = 13
    /** The drawing that stands for the artwork of an album or a book without one, in shares of the box's shorter side. */
    const val AUDIO_EMPTY_ARTWORK_SHARE = 0.25f
    const val AUDIO_EMPTY_ARTWORK_ALPHA = 0.4f
    /** A book's speed, written on its button; it grows with the text size. */
    const val AUDIO_SPEED_LABEL_SP = 15
    /** Between the chapter above the bar and which one it is. */
    const val AUDIO_CHAPTER_GAP_DP = 12

    /** The list panel: how close to an edge of the rows it was sent the ones past it are asked for (JS sends
     *  AUDIO_PLAYER_LIST_WINDOW at once), and how long a dragged order stays on screen when nobody answers.
     *  iOS: PlayerConstants.listEdgeThreshold, listMoveResetMs. */
    const val LIST_EDGE_THRESHOLD = 40
    const val LIST_MOVE_RESET_MS = 2000L

    /** The list panel scrolls while a held row's middle is this close to its top or bottom, in shares of its height,
     *  by up to this many of its heights a second at the very edge (ListRowDrag): where and how fast the JS queue
     *  (react-native-drax) does. iOS: the system's own. */
    const val LIST_DRAG_SCROLL_ZONE = 0.1f
    const val LIST_DRAG_SCROLL_SPEED = 0.8f

    /** The list panel's drawing, one family with the output sheet: the colors, ARGB, then the texts, the rows and the
     *  name field. iOS: PlayerConstants.list*; the row a finger holds is the system's there. */
    const val LIST_SHEET_COLOR = 0xFF1C1C1E
    const val LIST_HELD_ROW_COLOR = 0xFF3A3A3C
    const val LIST_SECONDARY_ALPHA = 0.6f
    const val LIST_FILL_ALPHA = 0.07f
    const val LIST_DISABLED_ALPHA = 0.4f
    const val LIST_HEADING_SP = 20
    const val LIST_TITLE_SP = 16
    const val LIST_TEXT_SP = 13
    const val LIST_SIDE_MARGIN_DP = 20
    const val LIST_HEADER_BOTTOM_DP = 10
    const val LIST_HEADER_GAP_DP = 3
    const val LIST_CAST_GAP_DP = 6
    const val LIST_CAST_DP = 14
    const val LIST_LABEL_TOP_DP = 12
    const val LIST_LABEL_BOTTOM_DP = 4
    const val LIST_ROW_HEIGHT_DP = 56
    const val LIST_ROW_GAP_DP = 12
    const val LIST_IMAGE_DP = 40
    const val LIST_IMAGE_RADIUS_DP = 4
    /** What stands on a row's right (over iOS's 18: a Material icon has a blank of its own around it), and its margin
     *  when it is a touch target, whose own blank does the rest. */
    const val LIST_GLYPH_DP = 20
    const val LIST_TARGET_MARGIN_DP = 8
    const val LIST_EMPTY_PADDING_DP = 44
    /** A book's panes: their titles in the heading's place (iOS widens their touch area, Compose does it itself). */
    const val LIST_TAB_GAP_DP = 22
    const val LIST_TAB_ALPHA = 0.5f
    /** A chapter's number in the image's place, which grows with the text size, and the bar under the one playing. */
    const val LIST_BODY_SP = 15
    const val LIST_NUMBER_WIDTH_SP = 22
    const val LIST_PROGRESS_TOP_DP = 7
    const val LIST_PROGRESS_HEIGHT_DP = 3
    const val LIST_PROGRESS_RADIUS_DP = 2
    const val LIST_PROGRESS_ALPHA = 0.2f
    /** A list with nothing in it that says what it is for: a drawing, a title, a sentence (LIST_BODY_SP). */
    const val LIST_EMPTY_TOP_DP = 76
    const val LIST_EMPTY_GLYPH_DP = 30
    const val LIST_EMPTY_TITLE_TOP_DP = 14
    const val LIST_EMPTY_TITLE_SP = 17
    const val LIST_EMPTY_TEXT_TOP_DP = 4
    const val LIST_FIELD_COLOR = 0xFF262626
    const val LIST_PLACEHOLDER_COLOR = 0xFF737373
    const val LIST_FIELD_RADIUS_DP = 12
    const val LIST_FIELD_PADDING_X_DP = 16
    const val LIST_FIELD_PADDING_Y_DP = 14
    const val LIST_BUTTON_HEIGHT_DP = 48

    /** What removes something, in a menu, ARGB: iOS has the system's destructive red. */
    const val DESTRUCTIVE_COLOR = 0xFFFF453A
}
