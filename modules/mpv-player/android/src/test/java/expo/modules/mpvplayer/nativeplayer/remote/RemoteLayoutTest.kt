package expo.modules.mpvplayer.nativeplayer.remote

import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.pow
import kotlin.math.roundToInt

// The remote screen picks its layout from the window's size class, never from the device model, and the
// artwork gives up its height before any text or control is cut. Same cases as iOS's RemoteLayoutTests.
class RemoteLayoutTest {
    @Test
    fun aTallNarrowScreenTakesThePortraitLayout() {
        assertEquals(RemoteLayout.PORTRAIT, RemoteLayout.of(390.0, 844.0))
    }

    @Test
    fun aShortScreenTakesTheLandscapeLayout() {
        assertEquals(RemoteLayout.LANDSCAPE, RemoteLayout.of(844.0, 390.0))
        // A short window stays landscape however wide it is: a tablet's split view at the bottom.
        assertEquals(RemoteLayout.LANDSCAPE, RemoteLayout.of(1180.0, 400.0))
    }

    // Wide only when wider than tall: a tablet held upright takes the phone's layout, the artwork above the controls.
    @Test
    fun aWideScreenPutsTheArtworkBesideTheControls() {
        assertEquals(RemoteLayout.WIDE, RemoteLayout.of(1180.0, 820.0))
        assertEquals(RemoteLayout.PORTRAIT, RemoteLayout.of(820.0, 1180.0))
    }

    // Unfolded, a phone held upright keeps the phone's layout; on its side, it is wide.
    @Test
    fun aFoldedThenUnfoldedPhoneChangesLayout() {
        assertEquals(RemoteLayout.PORTRAIT, RemoteLayout.of(360.0, 800.0))
        assertEquals(RemoteLayout.PORTRAIT, RemoteLayout.of(673.0, 841.0))
        assertEquals(RemoteLayout.WIDE, RemoteLayout.of(841.0, 673.0))
        assertEquals(RemoteLayout.PORTRAIT, RemoteLayout.of(360.0, 800.0))
    }

    // Couched, a narrow window would leave the controls beside the artwork less width than they need.
    @Test
    fun aShortNarrowWindowStandsUpright() {
        assertEquals(RemoteLayout.PORTRAIT, RemoteLayout.of(360.0, 400.0))
        assertEquals(RemoteLayout.PORTRAIT, RemoteLayout.of(PlayerConstants.REMOTE_COUCHED_MIN_WIDTH_DP - 1, 400.0))
        assertEquals(RemoteLayout.LANDSCAPE, RemoteLayout.of(PlayerConstants.REMOTE_COUCHED_MIN_WIDTH_DP, 400.0))
        // The narrowest phone held sideways is still couched.
        assertEquals(RemoteLayout.LANDSCAPE, RemoteLayout.of(640.0, 360.0))
    }

    @Test
    fun theCouchedColumnHoldsTheTransport() {
        val width = PlayerConstants.REMOTE_COUCHED_MIN_WIDTH_DP
        // Couched, the column is the other of the two equal halves.
        val column = RemoteMetrics.besideWidth(RemoteLayout.LANDSCAPE, width)!!
        val t = RemoteTransport.of(RemoteLayout.LANDSCAPE)
        val buttons = 2 * t.sideDp + 2 * t.seekDp + t.playDp
        assertTrue("column $column under the buttons $buttons", column >= buttons)
    }

    @Test
    fun theSmallButtonsAreAndroidsTouchTarget() {
        assertEquals(48.0, PlayerConstants.REMOTE_BUTTON_SMALL_DP, 0.0)
    }

    // The five buttons are 268 wide with the small ones at 48, 260 on iOS: in the narrowest couched windows the gutter
    // gives way first, so the column keeps the width they need.
    @Test
    fun theCouchedGutterGivesWayBeforeTheColumn() {
        for ((width, gutter) in listOf(500.0 to 8.0, 592.0 to 8.0, 607.0 to 23.0, 608.0 to 24.0, 900.0 to 24.0)) {
            assertEquals("gutter at $width", gutter, RemoteMetrics.landscapeGutter(width), 1e-9)
        }
    }

    // The smallest phone, with the 48 buttons: the artwork keeps its minimum up to a doubled text, and the five
    // buttons keep a gap in its 312 column.
    @Test
    fun everythingStillFitsTheSmallPhone() {
        for (scale in listOf(1.0, 2.0)) {
            val artwork = RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, 360.0, 640.0, scale)
            assertTrue("artwork $artwork at $scale", artwork >= PlayerConstants.REMOTE_ARTWORK_MIN_DP)
        }
        assertEquals(11.0, RemoteTransport.fittingGap(312.0, 268.0, 5, 20.0), 1e-9)
    }

    @Test
    fun aNarrowSplitViewOnATabletIsPortrait() {
        assertEquals(RemoteLayout.PORTRAIT, RemoteLayout.of(400.0, 1024.0))
    }

    @Test
    fun theArtworkShrinksBeforeAnythingIsCut() {
        val default = RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, 360.0, 640.0, 1.0)
        val large = RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, 360.0, 640.0, 2.0)
        assertTrue("artwork $large at 2.0 is not under $default at 1.0", large < default)
        // Above its minimum, the artwork leaves room for everything else: the column does not scroll.
        for ((scale, artwork) in listOf(1.0 to default, 2.0 to large)) {
            assertTrue(artwork > PlayerConstants.REMOTE_ARTWORK_MIN_DP)
            val rest = RemoteMetrics.chromeHeight(RemoteLayout.PORTRAIT, scale)
            assertTrue("$artwork + $rest overflows 640 at $scale", artwork + rest <= 640.0)
        }
    }

    // Measured at the probe on a 1080x2400 phone at 420 dpi, default text size, every slot filled: header 48, three
    // gaps of 16 and two of 24, titles 50 (title 26, subtitle 24), bar block 123 (chapter 24, times 24, the track and
    // its margins 75), transport 68, bottom row 48 = 433. At font scale 1.3 the chrome grew by 25: the text is 83 of it. Compose's
    // line heights make it taller than iOS's 378 (Swift's RemoteLayoutTests).
    @Test
    fun theUprightChromeMatchesTheMeasuredScreen() {
        val one = RemoteMetrics.chromeHeight(RemoteLayout.PORTRAIT, 1.0)
        val two = RemoteMetrics.chromeHeight(RemoteLayout.PORTRAIT, 2.0)
        assertEquals(433.0, one, 0.0)
        assertEquals(83.0, two - one, 0.0)
    }

    @Test
    fun theArtworkNeverGoesUnderItsMinimum() {
        val min = PlayerConstants.REMOTE_ARTWORK_MIN_DP
        assertEquals(min, RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, 320.0, 480.0, 3.0), 0.0)
        assertEquals(min, RemoteMetrics.artworkHeight(RemoteLayout.WIDE, 600.0, 120.0, 1.0), 0.0)
        // Nor over its maximum, on the largest tablet.
        val max = PlayerConstants.REMOTE_ARTWORK_MAX_DP
        assertEquals(max, RemoteMetrics.artworkHeight(RemoteLayout.WIDE, 1366.0, 1024.0, 1.0), 0.0)
        assertEquals(432.0, RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, 480.0, 1600.0, 1.0), 0.0)
    }

    // Upright, a tablet's artwork grows with its screen as a phone's does: on a Pixel Tablet (800 x 1232 under the
    // bars) it stopped at 420; it now takes 90 % of the width, the share the widest phone's margins leave it. A
    // phone keeps its margins' width unless its height binds first, and the wide layout its maximum.
    @Test
    fun uprightTheArtworkGrowsWithTheScreen() {
        assertEquals(720.0, RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, 800.0, 1232.0, 1.0), 1e-9)
        for ((width, height, side) in listOf(Triple(360.0, 740.0, 307.0), Triple(411.0, 860.0, 363.0), Triple(448.0, 900.0, 400.0))) {
            assertEquals("phone $width", side, RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, width, height, 1.0), 0.0)
        }
        val couched = RemoteMetrics.artworkHeight(RemoteLayout.WIDE, 1280.0, 752.0, 1.0)
        assertEquals(PlayerConstants.REMOTE_ARTWORK_MAX_DP, couched, 0.0)
    }

    @Test
    fun theArtworkIsNeverWiderThanItsColumn() {
        val portrait = RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, 360.0, 1200.0, 1.0)
        assertEquals(360.0 - 2 * PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP, portrait, 0.0)
        val wide = RemoteMetrics.artworkHeight(RemoteLayout.WIDE, 673.0, 841.0, 1.0)
        assertTrue("wide artwork $wide takes more than its share of 673", wide <= 673.0 * PlayerConstants.REMOTE_WIDE_ARTWORK_FRACTION)
    }

    // Wide, the artwork is centered in its share of the width. Sized to the whole share, it touched the titles beside
    // it on a tablet upright or an unfolded phone; it keeps the side margin on each side of its box.
    @Test
    fun theWideArtworkKeepsAMarginBesideTheColumn() {
        for (width in listOf(673.0, 800.0, 841.0)) {
            val box = RemoteMetrics.besideWidth(RemoteLayout.WIDE, width)!!
            val artwork = RemoteMetrics.artworkHeight(RemoteLayout.WIDE, width, 1280.0, 1.0)
            val margin = (box - artwork) / 2
            assertTrue("wide artwork $artwork leaves $margin beside the column at $width", margin >= PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP)
        }
    }

    // Wide, the top bar stands above the artwork as couched, and the artwork keeps the side margin above and below.
    @Test
    fun theWideChromeIsTheTopBarAndTheMargins() {
        assertEquals(96.0, RemoteMetrics.chromeHeight(RemoteLayout.WIDE, 1.0, null), 0.0)
        assertEquals(108.0, RemoteMetrics.chromeHeight(RemoteLayout.WIDE, 1.0, 60.0), 0.0)
    }

    // A film's poster on an 11 inch iPad on its side: the 420 square's box, the image 280 wide in it.
    @Test
    fun wideAPosterKeepsItsShapeInTheSquare() {
        val box = RemoteMetrics.artworkBox(RemoteLayout.WIDE, 1194.0, 834.0, 1.0, 2.0 / 3.0)
        assertEquals(RemoteBox(420.0, 420.0), box)
        val image = RemoteMetrics.imageSize(box, 2.0 / 3.0)
        assertEquals(280.0, image.widthDp, 1e-9)
        assertEquals(420.0, image.heightDp, 1e-9)
    }

    // At a large text the top bar grows: measured at 120 in a 1000 x 500 window it leaves 332, not the 402 of the
    // artwork's share of the width.
    @Test
    fun theWideArtworkGivesWayToATallTopBar() {
        assertEquals(332.0, RemoteMetrics.artworkHeight(RemoteLayout.WIDE, 1000.0, 500.0, 2.0, 120.0), 1e-9)
        assertEquals(RemoteBox(332.0, 332.0), RemoteMetrics.artworkBox(RemoteLayout.WIDE, 1000.0, 500.0, 2.0, null, 120.0))
    }

    // Five buttons and their gaps (348 upright) are wider than the column of a 360dp phone (312): the gap gives
    // way, never a button. Wide from 600, the column is 0.55w - 48, 282 there, under the 372 the 28 gap asks for.
    @Test
    fun theTransportGapGivesWayOnANarrowColumn() {
        val upright = RemoteTransport.of(RemoteLayout.PORTRAIT)
        val five = 2 * upright.sideDp + 2 * upright.seekDp + upright.playDp
        assertEquals(11.0, upright.fittingGap(312.0, five, 5), 1e-9)
        assertEquals(3.5, RemoteTransport.of(RemoteLayout.WIDE).fittingGap(282.0, five, 5), 1e-9)
        // With room, the design's gap; never below zero; one button has no gap to fit.
        assertEquals(PlayerConstants.REMOTE_TRANSPORT_GAP_PORTRAIT_DP, upright.fittingGap(363.0, five, 5), 0.0)
        assertEquals(0.0, upright.fittingGap(200.0, five, 5), 0.0)
        assertEquals(upright.gapDp, upright.fittingGap(10.0, upright.playDp, 1), 0.0)
    }

    @Test
    fun theWideArtworkGetsItsShareOfTheWholeWidth() {
        // Its box is the share of the screen's width the artwork is sized against, whatever the column beside it
        // takes; a weight against the column's would leave it 0.45 / 1.45 of the row, under a third.
        for (width in listOf(673.0, 800.0, 1280.0)) {
            val box = RemoteMetrics.besideWidth(RemoteLayout.WIDE, width)
            assertEquals(width * PlayerConstants.REMOTE_WIDE_ARTWORK_FRACTION, box!!, 0.0)
            val artwork = RemoteMetrics.artworkHeight(RemoteLayout.WIDE, width, 800.0, 1.0)
            assertTrue("wide artwork $artwork does not fit its box $box at $width", artwork <= box)
        }
        // Upright, nothing stands beside the column.
        assertEquals(null, RemoteMetrics.besideWidth(RemoteLayout.PORTRAIT, 390.0))
    }

    // Couched (validated by Gauvain on the 19/11 captures): two equal halves between the side margins and the
    // gutter, the image in its own shape, as large as its half and the band under the top bar leave it (an inset
    // above and below). Measured on the Medium_Phone emulator lying down, 914 x 363 within the system bars.
    @Test
    fun couchedTheImageTakesItsShapeInTheLeftHalf() {
        assertEquals(421.0, RemoteMetrics.besideWidth(RemoteLayout.LANDSCAPE, 914.0)!!, 1e-9)
        val cases = listOf(
            // An episode's wide image is as wide as its half.
            16.0 / 9.0 to RemoteBox(421.0, 421.0 * 9 / 16),
            // A poster is as tall as the band leaves: 363 - 48 - 2 x 16.
            2.0 / 3.0 to RemoteBox(283.0 * 2 / 3, 283.0),
            // No shape known, another server's media: the square the artwork always had.
            null to RemoteBox(283.0, 283.0),
        )
        for ((ratio, expected) in cases) {
            val box = RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 914.0, 363.0, 1.0, ratio)
            assertEquals("width at $ratio", expected.widthDp, box.widthDp, 1e-9)
            assertEquals("height at $ratio", expected.heightDp, box.heightDp, 1e-9)
        }
        // A small phone, 640 x 360: halves of 284.
        assertEquals(284.0, RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 640.0, 360.0, 1.0, 16.0 / 9.0).widthDp, 1e-9)
    }

    // Couched, the band is what the top bar leaves as it is measured: at an accessibility font the target button
    // outgrows the 48 of the other buttons, and a fixed height pushed the image past its band (review of the 19/11).
    // Before the first measure, the 48 of its buttons.
    @Test
    fun couchedTheBandIsWhatTheMeasuredTopBarLeaves() {
        val poster = 2.0 / 3.0
        assertEquals(271.0, RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 914.0, 363.0, 2.0, poster, 60.0).heightDp, 1e-9)
        assertEquals(283.0, RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 914.0, 363.0, 2.0, poster, null).heightDp, 1e-9)
    }

    // Couched, the text stands beside the image, not above or below it: a larger font leaves the image as it is
    // (the column scrolls instead). A shape that cannot be one is the square too.
    @Test
    fun couchedTheImageIgnoresTheFontScaleAndAShapeThatIsNone() {
        val one = RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 914.0, 363.0, 1.0, 2.0 / 3.0)
        assertEquals(one, RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 914.0, 363.0, 2.0, 2.0 / 3.0))
        val square = RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 914.0, 363.0, 1.0, null)
        for (bad in listOf(0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertEquals("shape $bad", square, RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 914.0, 363.0, 1.0, bad))
        }
    }

    // Upright and wide, a wide image keeps the square; wide, a poster does too. Only an upright poster grows taller.
    @Test
    fun uprightAndWideTheArtworkStaysASquare() {
        for ((layout, w, h) in listOf(Triple(RemoteLayout.PORTRAIT, 390.0, 844.0), Triple(RemoteLayout.WIDE, 1180.0, 820.0))) {
            val side = RemoteMetrics.artworkHeight(layout, w, h, 1.0)
            assertEquals(RemoteBox(side, side), RemoteMetrics.artworkBox(layout, w, h, 1.0, 16.0 / 9.0))
        }
        val wide = RemoteMetrics.artworkHeight(RemoteLayout.WIDE, 1180.0, 820.0, 1.0)
        assertEquals(RemoteBox(wide, wide), RemoteMetrics.artworkBox(RemoteLayout.WIDE, 1180.0, 820.0, 1.0, 2.0 / 3.0))
    }

    // Upright, a poster stood in its square: 242 wide on the 1080x2400 phone (411 x 866 under the bars), with 433 of
    // height left by the rest of the screen. Its box now grows taller into that height, never narrower than the
    // square, and gives up what the titles take past their first lines, so the column does not scroll; below the
    // square only when they need it (uprightTheTitlesExtraLinesComeOutOfTheArtworkBelowItsSquare).
    @Test
    fun uprightAPosterGrowsTallerThanItsSquare() {
        val poster = 2.0 / 3.0
        fun box(w: Double, h: Double, shape: Double?, titlesExtra: Double = 0.0, scale: Double = 1.0) =
            RemoteMetrics.artworkBox(RemoteLayout.PORTRAIT, w, h, scale, shape, titlesExtraDp = titlesExtra)
        fun assertBox(expected: RemoteBox, actual: RemoteBox, what: String) {
            assertEquals("$what width", expected.widthDp, actual.widthDp, 1e-9)
            assertEquals("$what height", expected.heightDp, actual.heightDp, 1e-9)
        }
        val phone = box(411.0, 866.0, poster)
        assertBox(RemoteBox(363.0, 433.0), phone, "phone")
        assertBox(RemoteBox(433.0 * 2 / 3, 433.0), RemoteMetrics.imageSize(phone, poster), "phone image")
        assertBox(RemoteBox(363.0, 407.0), box(411.0, 866.0, poster, titlesExtra = 26.0), "title on two lines")
        assertBox(RemoteBox(720.0, 799.0), box(800.0, 1232.0, poster), "tablet")
        // With no height to spare, at a larger text or in a shorter window, it keeps the square it had.
        for ((w, h, extra, scale) in listOf(listOf(411.0, 700.0, 0.0, 1.0), listOf(411.0, 866.0, 0.0, 3.0))) {
            val side = RemoteMetrics.artworkHeight(RemoteLayout.PORTRAIT, w, h, scale)
            assertBox(RemoteBox(side, side), box(w, h, poster, extra, scale), "no room $w x $h +$extra at $scale")
        }
        // A square image, or a shape that is none, keeps the square.
        for (shape in listOf(1.0, null, 0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertBox(RemoteBox(363.0, 363.0), box(411.0, 866.0, shape), "shape $shape")
        }
    }

    // On a short phone the square is already as tall as the rest of the screen leaves it, so a title on two lines had
    // nothing above the square to come out of: on an iPhone SE the box kept its 253 and the bottom row went 7 off the
    // screen (10/12). The titles' extra lines now come out of the box, below the square if they must, down to the
    // artwork's minimum, whatever the image's shape: the controls stay on the screen. Here a 640dp phone under its
    // bars (360 x 592, square 159) with a second title line of 25.
    @Test
    fun uprightTheTitlesExtraLinesComeOutOfTheArtworkBelowItsSquare() {
        val chrome = RemoteMetrics.chromeHeight(RemoteLayout.PORTRAIT, 1.0)
        fun box(w: Double, h: Double, shape: Double?, titlesExtra: Double) =
            RemoteMetrics.artworkBox(RemoteLayout.PORTRAIT, w, h, 1.0, shape, titlesExtraDp = titlesExtra)
        for (shape in listOf(2.0 / 3.0, 1.0, 16.0 / 9.0, null)) {
            val b = box(360.0, 592.0, shape, 25.0)
            assertEquals("shape $shape width", 159.0, b.widthDp, 1e-9)
            assertEquals("shape $shape height", 134.0, b.heightDp, 1e-9)
            assertTrue("shape $shape pushes the controls off", b.heightDp + chrome + 25.0 <= 592.0)
        }
        // A tall phone's square had the height to spare: 200 of titles take it from 363 down to 233.
        assertEquals(RemoteBox(363.0, 233.0), box(411.0, 866.0, 2.0 / 3.0, 200.0))
        // Never under the artwork's minimum: past it, the column scrolls as before.
        assertEquals(RemoteBox(159.0, PlayerConstants.REMOTE_ARTWORK_MIN_DP), box(360.0, 592.0, 2.0 / 3.0, 100.0))
        // On one line, the short phone keeps its square.
        assertEquals(RemoteBox(159.0, 159.0), box(360.0, 592.0, 2.0 / 3.0, 0.0))
    }

    // The failure and skip bands lie on the image, not on the square it sits in: a poster is narrower than its square,
    // a wide episode image shorter. Couched the box has the image's shape already; an unknown shape fills the box.
    @Test
    fun theBandsLieOnTheImageNotOnItsSquare() {
        val square = RemoteBox(300.0, 300.0)
        assertEquals(RemoteBox(200.0, 300.0), RemoteMetrics.imageSize(square, 2.0 / 3.0))
        assertEquals(RemoteBox(300.0, 168.75), RemoteMetrics.imageSize(square, 16.0 / 9.0))
        for (bad in listOf(null, 0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertEquals("shape $bad", square, RemoteMetrics.imageSize(square, bad))
        }
        val couched = RemoteMetrics.artworkBox(RemoteLayout.LANDSCAPE, 914.0, 363.0, 1.0, 2.0 / 3.0)
        val image = RemoteMetrics.imageSize(couched, 2.0 / 3.0)
        assertEquals(couched.widthDp, image.widthDp, 1e-9)
        assertEquals(couched.heightDp, image.heightDp, 1e-9)
    }

    // A failure is said on a veil over the image; under an image too narrow or too short for the message and its
    // capsule, on a panel as wide as the image's place.
    @Test
    fun theFailureVeilNeedsRoom() {
        for ((size, expected) in listOf(
            (280.0 to 220.0) to RemoteFailureLayout.VEIL,
            (279.0 to 420.0) to RemoteFailureLayout.PANEL,
            (420.0 to 219.0) to RemoteFailureLayout.PANEL,
            (96.0 to 96.0) to RemoteFailureLayout.PANEL,
            (420.0 to 420.0) to RemoteFailureLayout.VEIL,
            (280.0 to 420.0) to RemoteFailureLayout.VEIL,
        )) {
            assertEquals("$size", expected, RemoteFailureLayout.of(size.first, size.second))
        }
    }

    // A long title at the largest text sizes: the panel gives the message as many lines as the veil, or it would cut what
    // says the send failed.
    @Test
    fun thePanelSaysAsMuchAsTheVeil() {
        assertEquals(3, PlayerConstants.REMOTE_FAILURE_PANEL_MESSAGE_MAX_LINES)
        assertEquals(3, PlayerConstants.REMOTE_FAILURE_MESSAGE_MAX_LINES)
    }

    // Still too long, the message shrinks, but never under its size at 100 %: there, and below it, nothing shrinks.
    @Test
    fun theFailureMessageNeverShrinksUnderItsPlainSize() {
        for ((scaled, expected) in listOf(15.0 to 1.0, 30.0 to 0.5, 20.0 to 0.75, 13.0 to 1.0)) {
            assertEquals("$scaled", expected, RemoteFailureLayout.messageMinShare(15.0, scaled), 0.0)
        }
    }

    // Without Play here the skip band stays on the image's bottom edge: the veil's text keeps clear of it, and the
    // panel, at the bottom of a square box a wide image does not fill, also clears the space under the image.
    @Test
    fun theFailureKeepsClearOfTheSkipBand() {
        for ((layout, image, expected) in listOf(
            Triple(RemoteFailureLayout.VEIL, 312.0, 44.0),
            Triple(RemoteFailureLayout.PANEL, 312.0, 44.0),
            Triple(RemoteFailureLayout.PANEL, 176.0, 112.0),
        )) {
            assertEquals("$layout over $image", expected, layout.skipBandRoom(312.0, image), 0.0)
        }
    }

    // Over the artwork while the title and five lines fit in it at the text size asked for, else in the middle of the
    // screen. Its full width is always enough: a larger text only wraps.
    @Test
    fun theTechnicalInfoLeavesAnArtworkTooSmallForIt() {
        for ((room, scale, expected) in listOf(
            Triple(RemoteBox(312.0, 312.0), 1.0, TechnicalInfoPlace.ARTWORK),
            Triple(RemoteBox(200.0, 160.0), 1.0, TechnicalInfoPlace.ARTWORK),
            Triple(RemoteBox(199.0, 160.0), 1.0, TechnicalInfoPlace.SCREEN),
            Triple(RemoteBox(200.0, 159.0), 1.0, TechnicalInfoPlace.SCREEN),
            Triple(RemoteBox(312.0, 312.0), 2.0, TechnicalInfoPlace.SCREEN),
            Triple(RemoteBox(340.0, 320.0), 2.0, TechnicalInfoPlace.ARTWORK),
            // 360 x 640 upright with the text at 200 %: the artwork is at its minimum.
            Triple(RemoteBox(96.0, 96.0), 2.0, TechnicalInfoPlace.SCREEN),
            // A smaller text is no reason to go under the plain size.
            Triple(RemoteBox(180.0, 150.0), 0.85, TechnicalInfoPlace.SCREEN),
        )) {
            assertEquals("$room at $scale", expected, TechnicalInfoPlace.of(asked = true, failure = null, room, scale))
        }
    }

    // The technical info card waits under the veil, its text would mix with the message's, and is back by itself once
    // the failure goes. The panel leaves it on the artwork; in the middle of the screen it would hide the panel and
    // its button, so it waits there too. Not asked for, it never shows.
    @Test
    fun theTechnicalInfoWaitsForAFailureItWouldHide() {
        fun shown(room: RemoteBox) = listOf(null, RemoteFailureLayout.VEIL, RemoteFailureLayout.PANEL, null)
            .map { TechnicalInfoPlace.of(asked = true, failure = it, room, textScale = 1.0) }
        val large = TechnicalInfoPlace.ARTWORK
        val small = TechnicalInfoPlace.SCREEN
        assertEquals(listOf(large, null, large, large), shown(RemoteBox(312.0, 312.0)))
        assertEquals(listOf(small, null, null, small), shown(RemoteBox(96.0, 96.0)))
        assertEquals(null, TechnicalInfoPlace.of(asked = false, failure = null, RemoteBox(312.0, 312.0), textScale = 1.0))
    }

    // The veil alone holds the contrast, WCAG's 4.5 for text, over a white image: before Android 12 nothing blurs it.
    @Test
    fun theVeilKeepsWhiteTextReadableOnAWhiteImage() {
        val pixel = (255 * (1 - PlayerConstants.REMOTE_FAILURE_VEIL_ALPHA.toDouble())).roundToInt() / 255.0
        val contrast = 1.05 / (((pixel + 0.055) / 1.055).pow(2.4) + 0.05)
        assertTrue("contrast $contrast", contrast >= 4.5)
        assertEquals(6.19, contrast, 0.01)
    }

    // The top bar's ink meets the margins: the chevron's 48 box has 16 of air on its left, the dots of "more" 22 on
    // their right, a track button's 22 icon 13; the TV button's pill ends at its box.
    @Test
    fun couchedTheTopBarsInkMeetsTheMargins() {
        assertEquals(16.0 to 22.0, RemoteMetrics.topBarInkInsets(RemoteTopBarEnd.MORE))
        assertEquals(16.0 to 13.0, RemoteMetrics.topBarInkInsets(RemoteTopBarEnd.TRACK_BUTTON))
        assertEquals(16.0 to 0.0, RemoteMetrics.topBarInkInsets(RemoteTopBarEnd.TARGET))
        // What ends the bar: "more" when it has a menu, else the last track button, else the TV.
        assertEquals(RemoteTopBarEnd.MORE, RemoteTopBarEnd.of(showsMore = true, trackButtons = 3))
        assertEquals(RemoteTopBarEnd.TRACK_BUTTON, RemoteTopBarEnd.of(showsMore = false, trackButtons = 1))
        assertEquals(RemoteTopBarEnd.TARGET, RemoteTopBarEnd.of(showsMore = false, trackButtons = 0))
    }

    // Couched, the titles go up by the air above their capitals, into what the column leaves above itself and no
    // further: past the scrolling view's edge, they are cut.
    @Test
    fun couchedTheTitlesRiseOnlyIntoFreeRoom() {
        fun room(slots: Double, gaps: Double) = RemoteMetrics.titlesLiftRoom(viewportDp = 300.0, columnDp = 268.0, slotsDp = slots, gapsDp = gaps)
        // The column as tall as an image inset by 16: 16 above it, whatever its slots leave free inside.
        assertEquals(16.0, room(slots = 0.0, gaps = 40.0), 0.0)
        assertEquals(16.0, room(slots = 200.0, gaps = 40.0), 0.0)
        // Slots taller than the image take it, half above and half below.
        assertEquals(5.0, room(slots = 250.0, gaps = 40.0), 0.0)
        // The column fills the view, or scrolls: none.
        assertEquals(0.0, room(slots = 300.0, gaps = 0.0), 0.0)
        assertEquals(0.0, room(slots = 380.0, gaps = 0.0), 0.0)
    }
}
