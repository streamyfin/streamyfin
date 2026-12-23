import Foundation

/// The chrome's values that code outside its view model reads too, as Android's PlayerConstants holds them.
enum PlayerConstants {
	/// More than this far into a chapter, "previous chapter" restarts it; past it into an item, the
	/// Cast engine's previous restarts the item.
	static let chapterRestartThreshold: Double = 3
	/// How many times, and how far apart, a player back from picture in picture asks for its screen while the page
	/// refuses it. AVKit waits one second for it, then pauses the video and closes the window: the last try falls
	/// before.
	static let pipScreenReturnTries = 8
	static let pipScreenReturnRetryDelay: TimeInterval = 0.1
	/// How long to wait for AVKit to open the window before checking SyncPlay and restoring a hidden screen.
	static let pipWindowOpenTimeout: TimeInterval = 3
	/// The fake remote engine (tests, debug probe): how long its "TV" takes to load, how long each of its items
	/// lasts, and the item id whose load it fails, as a receiver the account cannot play on. Android:
	/// FAKE_REMOTE_LOAD_MS, FAKE_REMOTE_ITEM_SEC and FAKE_REMOTE_FAIL_ID.
	static let fakeRemoteLoadMs: Double = 600
	static let fakeRemoteItemSec: Double = 120
	static let fakeRemoteFailId = "fake-fail"

	/// The remote player's layout (RemoteLayout, RemoteMetrics), by size class and never by device model, in
	/// points: Android's REMOTE_*_DP, the same numbers. A window shorter than remoteCompactHeight is couched
	/// (at least remoteCouchedMinWidth wide); otherwise one at least remoteWideMinWidth wide, and wider than tall, puts
	/// the artwork beside the controls.
	static let remoteCompactHeight: Double = 480
	static let remoteWideMinWidth: Double = 600
	/// A short window narrower than this stands upright instead of couched: couched, the column beside the artwork
	/// (half of what the side margins and the gutter leave, RemoteMetrics.besideWidth) would be narrower than the five
	/// transport buttons with no gap between them (RemoteLayoutTests.theCouchedColumnHoldsTheTransport).
	static let remoteCouchedMinWidth: Double = 592
	/// The artwork takes what the rest leaves, between these two; it gives up its height before anything else.
	/// Upright, the maximum grows with the window, to this share of its width when that is more, so a tablet's artwork
	/// is as large a part of its screen as a phone's: a phone's margins leave it 87 to 89 %, under 420, so no phone
	/// changes. Android: REMOTE_PORTRAIT_ARTWORK_MAX_SHARE.
	static let remoteArtworkMin: Double = 96
	static let remoteArtworkMax: Double = 420
	static let remotePortraitArtworkMaxShare: Double = 0.9
	static let remoteHorizontalPadding: Double = 24
	/// The remote screen draws the technical info panel within the artwork, this far from its edges.
	/// Android: REMOTE_TECHNICAL_INFO_INSET_DP.
	static let remoteTechnicalInfoInset: Double = 8
	/// Under this much artwork, at the text's scale, the card has no room for its title and five lines: it goes to the
	/// middle of the screen (TechnicalInfoPlace), this far from its edges.
	/// Android: REMOTE_TECHNICAL_INFO_MIN_ARTWORK_*_DP, and TechnicalInfoLayer's margin.
	static let remoteTechnicalInfoMinArtworkWidth: Double = 200
	static let remoteTechnicalInfoMinArtworkHeight: Double = 160
	static let remoteTechnicalInfoScreenInset: Double = 16
	/// The remote screen's technical info card is at most this wide, Android's panel; the local panel has its own.
	/// Android: TECHNICAL_INFO_WIDTH_DP.
	static let remoteTechnicalInfoMaxWidth: Double = 320
	/// On the remote card, the label's share of a line; the value takes the rest.
	/// Android: REMOTE_TECHNICAL_INFO_LABEL_SHARE.
	static let remoteTechnicalInfoLabelShare: Double = 0.4
	/// A remote control the TV's state leaves inactive (reconnecting, nothing loaded) is drawn at this opacity.
	/// Android: REMOTE_INERT_ALPHA.
	static let remoteInertOpacity: Double = 0.4
	/// The segment skip's band across the bottom of the remote artwork, at least this tall.
	/// Android: REMOTE_SKIP_BANNER_HEIGHT_DP.
	static let remoteSkipBannerHeight: Double = 44
	/// A failure said on the image: a veil this dark over it, the image blurred under it, the message in its middle and
	/// Play here under it in a white capsule. An image smaller than this has no room for them: a panel as wide as the
	/// image's place says it instead. A message past its lines shrinks, never under its size at 100 %
	/// (RemoteFailureLayout.messageMinShare). Android: REMOTE_FAILURE_*.
	static let remoteFailureVeilMinWidth: Double = 280
	static let remoteFailureVeilMinHeight: Double = 220
	static let remoteFailureVeilOpacity: Double = 0.62
	static let remoteFailureBlurRadius: Double = 7
	static let remoteFailureVeilGap: Double = 16
	static let remoteFailureMessageSize: Double = 17
	static let remoteFailureMessageLine: Double = 22
	static let remoteFailureMessageMaxLines = 3
	static let remoteFailureMessageMaxWidth: Double = 300
	static let remoteFailurePanelOpacity: Double = 0.85
	static let remoteFailurePanelRadius: Double = 14
	static let remoteFailurePanelPadding: Double = 12
	static let remoteFailurePanelGap: Double = 10
	static let remoteFailurePanelMessageSize: Double = 15
	static let remoteFailurePanelMessageLine: Double = 20
	static let remoteFailurePanelMessageMaxLines = 3
	/// Play here's capsule, at least the small button's height: its corners, its margins, the gap after the triangle,
	/// and its label, which shrinks on one line down to this share before it wraps to remotePlayHereMaxLines.
	/// Android: REMOTE_PLAY_HERE_*.
	static let remotePlayHereRadius: Double = 24
	static let remotePlayHereStart: Double = 18
	static let remotePlayHereEnd: Double = 22
	static let remotePlayHereIconGap: Double = 9
	static let remotePlayHereLabelSize: Double = 16
	static let remotePlayHereLabelMinShare: Double = 0.5
	static let remotePlayHereMaxLines = 2
	/// The Continue pill under the next episode, at least the small button's height, and Play here's capsule on the
	/// panel: white at this opacity. Android: REMOTE_PLAY_HERE_FILL_ALPHA.
	static let remotePlayHereFillOpacity: Double = 0.18
	/// The next episode's card at the end of the list the TV got: its 16:9 image is this wide.
	/// Android: REMOTE_NEXT_UP_IMAGE_WIDTH_DP.
	static let remoteNextUpImageWidth: Double = 112
	/// Wide, the artwork's share of the width, beside the column.
	static let remoteWideArtworkFraction: Double = 0.45
	/// Couched, the image and the column are two equal halves between the side margins, this far apart, down to the
	/// minimum in a window too narrow for the five transport buttons (RemoteMetrics.landscapeGutter); the image
	/// keeps this inset above and below in the band under the top bar. Android: REMOTE_LANDSCAPE_GUTTER_DP,
	/// REMOTE_LANDSCAPE_GUTTER_MIN_DP, REMOTE_LANDSCAPE_ARTWORK_INSET_DP.
	static let remoteLandscapeGutter: Double = 24
	static let remoteLandscapeGutterMin: Double = 8
	static let remoteLandscapeArtworkInset: Double = 16
	/// The air the top bar's end buttons have in their boxes, on the margin's side: the chevron's and the dots
	/// of "more", measured on an iPhone 17 capture (SF Symbols draw otherwise than Android's icons, so the numbers
	/// differ); a track button's 22 icon, not measured yet. The bar reaches past the margins by as much, so the ink
	/// meets them. Android: REMOTE_CHEVRON_INK_INSET_DP and the two others.
	static let remoteChevronInkInset: Double = 12.33
	static let remoteMoreInkInset: Double = 12.67
	static let remoteTrackButtonInkInset: Double = 11
	/// What the rest of the screen takes upright: the part that keeps its size (buttons, the bar's track, gaps) and
	/// the text, counted one line each at the font scale asked for. Measured at the probe on an iPhone 17 with every
	/// slot filled (RemoteLayoutTests.theUprightChromeMatchesTheMeasuredScreen).
	/// Then +16 for the transport's two wider gaps (remoteTransportSlotGap, 09/12), fixed in points.
	static let remotePortraitFixed: Double = 321
	static let remotePortraitText: Double = 73
	/// The remote transport (RemoteTransport): the chrome's three button sizes, and the gap between them,
	/// narrower upright so five buttons fit a phone's width. Android: REMOTE_BUTTON_*_DP, REMOTE_TRANSPORT_GAP_*_DP.
	static let remoteButtonSmall: Double = 44
	static let remoteButtonMedium: Double = 52
	static let remoteButtonPlay: Double = 68
	static let remoteTransportGapPortrait: Double = 20
	static let remoteTransportGap: Double = 28
	/// The remote screen's column: the gap between two slots, and the wider one above and below the transport, which
	/// keeps the pause and skip buttons a little apart from the bar's times and the TV's row (Gauvain, 09/12).
	/// Android: REMOTE_SLOT_GAP_DP, REMOTE_TRANSPORT_SLOT_GAP_DP.
	static let remoteSlotGap: Double = 16
	static let remoteTransportSlotGap: Double = 24
	/// The trickplay bubble's height over the bar: the local player's, and the remote screen's, a little larger
	/// (Gauvain, 09/12). Android: TRICKPLAY_BUBBLE_HEIGHT_DP, REMOTE_TRICKPLAY_BUBBLE_HEIGHT_DP.
	static let trickplayBubbleHeight: Double = 84
	static let remoteTrickplayBubbleHeight: Double = 100
	/// What is active or connected on the remote screen (the TV's name, subtitles on, the current episode, the
	/// chosen track), 0xRRGGBB: a light violet, 6:1 on the screen's darkest tones where the app's violet gives 2.2.
	/// Android: REMOTE_ACTIVE_COLOR.
	static let remoteActiveColor: UInt32 = 0xC9A7FB
	/// The remote screen's background with no tint from JS, 0xRRGGBB (constants/RemotePlayer.ts REMOTE_TINT_NEUTRAL),
	/// how long a new tint takes to fade in (REMOTE_TINT_FADE_MS), and the share of the height where the gradient
	/// reaches its bottom color, which then holds to the bottom edge. Android: REMOTE_TINT_*.
	static let remoteTintNeutralTop: UInt32 = 0x342E3D
	static let remoteTintNeutralBottom: UInt32 = 0x1F1927
	static let remoteTintFadeMs: Double = 300
	static let remoteTintGradientEnd: Double = 0.66
	/// A drag down closes the remote screen like the chevron once it covers this share of the screen's height, or ends
	/// faster than this many points per second (RemoteGestures). Android: REMOTE_DISMISS_*, the same numbers.
	static let remoteDismissDragFraction: Double = 0.25
	static let remoteDismissDragVelocity: Double = 1200

	/// How long the TV's level stays on the remote screen after it changes, restarted by the next change
	/// (VolumeIndicatorModel). Android: REMOTE_VOLUME_INDICATOR_MS, the same duration.
	static let remoteVolumeIndicatorDuration: TimeInterval = 1.5

	/// The relay engine (RelayEngine) keeps the target of a seek until the audio session publishes a position this
	/// close to it, the view model's own tolerance for a landed seek, or this long has passed: more than the second
	/// between two positions, so one sent before the seek never brings the bar back. Android: RELAY_SEEK_*.
	static let relaySeekSettleSec: Double = 0.5
	static let relaySeekHoldMs: Double = 2000

	/// How long a load lasts before the audio screen shows it, the bar greyed and the ring in play (LoadingDelay): the
	/// next track of a queue takes up to 370 ms on a TV, measured, and is no load to show. Android: AUDIO_LOADING_DELAY_MS.
	static let audioLoadingDelayMs: Double = 500

	// The audio screen's own places. Twins: AUDIO_* in PlayerConstants.kt.
	/// Between the titles and the heart on their right.
	static let audioTrailingGap: Double = 8
	/// The sleep timer's time left, in the room of the dot under the moon: at any text size it stays in this height.
	static let audioTimerLabelSize: Double = 11
	static let audioTimerLabelHeight: Double = 13
	/// The drawing that stands for the artwork of an album or a book without one, in shares of the box's shorter side.
	static let audioEmptyArtworkShare: Double = 0.25
	static let audioEmptyArtworkOpacity: Double = 0.4
	/// A book's speed, written on its button; it grows with the text size.
	static let audioSpeedLabelSize: Double = 15
	/// Between the chapter above the bar and which one it is; and how far around that line, a caption's height, a touch
	/// still opens the chapters (iOS only: Compose widens a small button's touch area itself).
	static let audioChapterGap: Double = 12
	static let audioChapterTouchOutset: Double = 15

	/// The player's panel on a couched iPad: its size, what it keeps from the window's edges, its corners, and how long
	/// it slides. The same as constants/PlayerPanel.ts; Android has no panel.
	static let panelWidth: Double = 400
	static let panelMargin: Double = 10
	static let panelRadius: Double = 16
	static let panelSlideMs: Double = 300

	/// The list panel: how close to an edge of the rows it was sent the ones past it are asked for (JS sends
	/// AUDIO_PLAYER_LIST_WINDOW at once), and how long a dragged order stays on screen when nobody answers.
	/// Android: LIST_EDGE_THRESHOLD, LIST_MOVE_RESET_MS.
	static let listEdgeThreshold = 40
	static let listMoveResetMs: Double = 2000
	/// The list drawn in the iPad's panel: how long it slides, how much it darkens what it leaves in sight, how far a
	/// drag down from its header closes it, and its handle, whose touch is as tall as the header's top margin.
	static let listSlideMs: Double = 300
	static let listScrimOpacity: Double = 0.4
	static let listCloseDrag: Double = 80
	static let listHandleWidth: Double = 36
	static let listHandleHeight: Double = 5
	static let listHandleTouchWidth: Double = 120
	static let listHandleOpacity: Double = 0.3
	/// The list panel's drawing, one family with the output sheet: the colors, 0xRRGGBB, then the texts, the rows and
	/// the name field. Android: LIST_*, its touch targets at 48.
	static let listSheetColor: UInt32 = 0x1C1C1E
	static let listSecondaryOpacity: Double = 0.6
	static let listFillOpacity: Double = 0.07
	static let listDisabledOpacity: Double = 0.4
	static let listHeadingSize: Double = 20
	static let listTitleSize: Double = 16
	static let listTextSize: Double = 13
	static let listSideMargin: Double = 20
	static let listHeaderTop: Double = 28
	static let listHeaderBottom: Double = 10
	static let listHeaderGap: Double = 3
	static let listCastGap: Double = 6
	static let listCastSize: Double = 14
	static let listLabelTop: Double = 12
	static let listLabelBottom: Double = 4
	static let listRowHeight: Double = 56
	static let listRowGap: Double = 12
	static let listImageSize: Double = 40
	static let listImageRadius: Double = 4
	/// What stands on a row's right, and its margin when it is a touch target, whose own blank does the rest.
	static let listGlyphSize: Double = 18
	static let listTargetMargin: Double = 8
	static let listEmptyPadding: Double = 44
	/// A book's panes: their titles in the heading's place, each touched as far around as makes a target of its line.
	static let listTabGap: Double = 22
	static let listTabOpacity: Double = 0.5
	static let listTabTouchOutset: Double = 10
	/// A chapter's number in the image's place, which grows with the text size, and the bar under the one playing.
	static let listBodySize: Double = 15
	static let listNumberWidth: Double = 22
	static let listProgressTop: Double = 7
	static let listProgressHeight: Double = 3
	static let listProgressRadius: Double = 2
	static let listProgressOpacity: Double = 0.2
	/// A list with nothing in it that says what it is for: a drawing, a title, a sentence (listBodySize).
	static let listEmptyTop: Double = 76
	static let listEmptyGlyphSize: Double = 30
	static let listEmptyTitleTop: Double = 14
	static let listEmptyTitleSize: Double = 17
	static let listEmptyTextTop: Double = 4
	static let listFieldColor: UInt32 = 0x262626
	static let listPlaceholderColor: UInt32 = 0x737373
	static let listFieldRadius: Double = 12
	static let listFieldPaddingX: Double = 16
	static let listFieldPaddingY: Double = 14
	static let listButtonHeight: Double = 48
}
