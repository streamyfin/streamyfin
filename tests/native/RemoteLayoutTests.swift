import Foundation

// The remote screen picks its layout from the window's size class, never from the device model, and the
// artwork gives up its height before any text or control is cut. Same cases as Android's RemoteLayoutTest.
@main
enum RemoteLayoutTests {
	static var cases = 0

	static func check(_ ok: Bool, _ what: String) {
		cases += 1
		precondition(ok, what)
	}

	static func aTallNarrowScreenTakesThePortraitLayout() {
		check(RemoteLayout.of(width: 390, height: 844) == .portrait, "aTallNarrowScreenTakesThePortraitLayout")
	}

	static func aShortScreenTakesTheLandscapeLayout() {
		check(RemoteLayout.of(width: 844, height: 390) == .landscape, "aShortScreenTakesTheLandscapeLayout")
		// A short window stays landscape however wide it is: a tablet's split view at the bottom.
		check(RemoteLayout.of(width: 1180, height: 400) == .landscape, "aShortScreenTakesTheLandscapeLayout: wide and short")
	}

	// Wide only when wider than tall: a tablet held upright takes the phone's layout, the artwork above the controls.
	static func aWideScreenPutsTheArtworkBesideTheControls() {
		check(RemoteLayout.of(width: 1180, height: 820) == .wide, "aWideScreenPutsTheArtworkBesideTheControls: couched")
		check(RemoteLayout.of(width: 820, height: 1180) == .portrait, "aWideScreenPutsTheArtworkBesideTheControls: upright")
	}

	// Unfolded, a phone held upright keeps the phone's layout; on its side, it is wide.
	static func aFoldedThenUnfoldedPhoneChangesLayout() {
		check(RemoteLayout.of(width: 360, height: 800) == .portrait, "aFoldedThenUnfoldedPhoneChangesLayout: folded")
		check(RemoteLayout.of(width: 673, height: 841) == .portrait, "aFoldedThenUnfoldedPhoneChangesLayout: unfolded upright")
		check(RemoteLayout.of(width: 841, height: 673) == .wide, "aFoldedThenUnfoldedPhoneChangesLayout: unfolded on its side")
		check(RemoteLayout.of(width: 360, height: 800) == .portrait, "aFoldedThenUnfoldedPhoneChangesLayout: folded again")
	}

	// Couched, a narrow window would leave the controls beside the artwork less width than they need.
	static func aShortNarrowWindowStandsUpright() {
		check(RemoteLayout.of(width: 360, height: 400) == .portrait, "aShortNarrowWindowStandsUpright: 360")
		check(RemoteLayout.of(width: PlayerConstants.remoteCouchedMinWidth - 1, height: 400) == .portrait,
		      "aShortNarrowWindowStandsUpright: under the minimum")
		check(RemoteLayout.of(width: PlayerConstants.remoteCouchedMinWidth, height: 400) == .landscape,
		      "aShortNarrowWindowStandsUpright: at the minimum")
		// The narrowest phone held sideways is still couched.
		check(RemoteLayout.of(width: 667, height: 375) == .landscape, "aShortNarrowWindowStandsUpright: phone sideways")
	}

	static func theCouchedColumnHoldsTheTransport() {
		let width = PlayerConstants.remoteCouchedMinWidth
		// Couched, the column is the other of the two equal halves.
		let column = RemoteMetrics.besideWidth(layout: .landscape, width: width) ?? 0
		let t = RemoteTransport.of(.landscape)
		let buttons = 2 * t.side + 2 * t.seek + t.play
		check(column >= buttons, "theCouchedColumnHoldsTheTransport: column \(column) under the buttons \(buttons)")
	}

	// The five buttons are 260 wide, 268 on Android with its small ones at 48: in a window too narrow for them the
	// gutter gives way first, so the column keeps the width they need.
	static func theCouchedGutterGivesWayBeforeTheColumn() {
		for (width, gutter) in [(500.0, 8.0), (568, 8), (584, 16), (592, 24), (900, 24)] {
			let given = RemoteMetrics.landscapeGutter(width: width)
			check(near(given, gutter), "theCouchedGutterGivesWayBeforeTheColumn: \(given) at \(width)")
		}
	}

	static func aNarrowSplitViewOnATabletIsPortrait() {
		check(RemoteLayout.of(width: 400, height: 1024) == .portrait, "aNarrowSplitViewOnATabletIsPortrait")
	}

	static func theArtworkShrinksBeforeAnythingIsCut() {
		let normal = RemoteMetrics.artworkHeight(layout: .portrait, width: 360, height: 640, fontScale: 1)
		let large = RemoteMetrics.artworkHeight(layout: .portrait, width: 360, height: 640, fontScale: 2)
		check(large < normal, "theArtworkShrinksBeforeAnythingIsCut: \(large) at 2.0 is not under \(normal) at 1.0")
		// Above its minimum, the artwork leaves room for everything else: the column does not scroll.
		for (scale, artwork) in [(1.0, normal), (2.0, large)] {
			check(artwork > PlayerConstants.remoteArtworkMin, "theArtworkShrinksBeforeAnythingIsCut: above minimum")
			let rest = RemoteMetrics.chromeHeight(layout: .portrait, fontScale: scale)
			check(artwork + rest <= 640, "theArtworkShrinksBeforeAnythingIsCut: \(artwork) + \(rest) overflows at \(scale)")
		}
	}

	// Measured at the probe on an iPhone 17, default text size, every slot filled: header 44, five gaps of 16, titles
	// 48 (title 26, subtitle 18, 4 between), bar block 94 (chapter 14, times 15, the rest the track's touch area),
	// transport 68, bottom row 44. The four text lines (73) are the part that grows with the text size.
	static func theUprightChromeMatchesTheMeasuredScreen() {
		let one = RemoteMetrics.chromeHeight(layout: .portrait, fontScale: 1)
		let two = RemoteMetrics.chromeHeight(layout: .portrait, fontScale: 2)
		check(one == 394, "theUprightChromeMatchesTheMeasuredScreen: \(one), measured 394")
		check(two - one == 73, "theUprightChromeMatchesTheMeasuredScreen: text \(two - one), measured 73")
	}

	static func theArtworkNeverGoesUnderItsMinimum() {
		let min = PlayerConstants.remoteArtworkMin
		check(RemoteMetrics.artworkHeight(layout: .portrait, width: 320, height: 480, fontScale: 3) == min, "minimum: portrait")
		check(RemoteMetrics.artworkHeight(layout: .wide, width: 600, height: 120, fontScale: 1) == min, "minimum: wide")
		// Nor over its maximum, on the largest tablet.
		let max = PlayerConstants.remoteArtworkMax
		check(RemoteMetrics.artworkHeight(layout: .wide, width: 1366, height: 1024, fontScale: 1) == max, "maximum: wide")
		check(RemoteMetrics.artworkHeight(layout: .portrait, width: 480, height: 1600, fontScale: 1) == 432, "maximum: portrait")
	}

	// Upright, a tablet's artwork grows with its screen as a phone's does: on the iPad Air 11 (820 x 1136 under the
	// bars) it stopped at 420, 34 % of the width over 365 pt of nothing; it now takes 90 % of the width, the share the
	// widest phone's margins leave it (392 of 440). Every phone keeps its size, and the wide layout its maximum.
	static func uprightTheArtworkGrowsWithTheScreen() {
		let ipad = RemoteMetrics.artworkHeight(layout: .portrait, width: 820, height: 1136, fontScale: 1)
		check(abs(ipad - 738) < 1e-9, "uprightTheArtworkGrowsWithTheScreen: iPad Air upright \(ipad), not 738")
		let ipadPro = RemoteMetrics.artworkHeight(layout: .portrait, width: 1032, height: 1332, fontScale: 1)
		check(abs(ipadPro - 928.8) < 1e-9, "uprightTheArtworkGrowsWithTheScreen: iPad Pro 13 upright \(ipadPro), not 928.8")
		// The smallest phone is bound by its height: its artwork gave the transport's two wider gaps their 16 (09/12).
		for (width, height, side) in [(375.0, 647.0, 253.0), (402, 778, 354), (440, 830, 392)] {
			let phone = RemoteMetrics.artworkHeight(layout: .portrait, width: width, height: height, fontScale: 1)
			check(phone == side, "uprightTheArtworkGrowsWithTheScreen: phone \(width) is \(phone), was \(side)")
		}
		let couched = RemoteMetrics.artworkHeight(layout: .wide, width: 1180, height: 776, fontScale: 1)
		check(couched == PlayerConstants.remoteArtworkMax, "uprightTheArtworkGrowsWithTheScreen: iPad couched \(couched)")
	}

	static func theArtworkIsNeverWiderThanItsColumn() {
		let portrait = RemoteMetrics.artworkHeight(layout: .portrait, width: 360, height: 1200, fontScale: 1)
		check(portrait == 360 - 2 * PlayerConstants.remoteHorizontalPadding, "theArtworkIsNeverWiderThanItsColumn: portrait")
		let wide = RemoteMetrics.artworkHeight(layout: .wide, width: 673, height: 841, fontScale: 1)
		check(wide <= 673 * PlayerConstants.remoteWideArtworkFraction, "theArtworkIsNeverWiderThanItsColumn: wide")
	}

	// Its box is the share of the screen's width the artwork is sized against, whatever the column beside it takes.
	static func theWideArtworkGetsItsShareOfTheWholeWidth() {
		for width in [673.0, 800, 1280] {
			let box = RemoteMetrics.besideWidth(layout: .wide, width: width)
			check(box == width * PlayerConstants.remoteWideArtworkFraction, "theWideArtworkGetsItsShareOfTheWholeWidth: \(String(describing: box)) at \(width)")
			let artwork = RemoteMetrics.artworkHeight(layout: .wide, width: width, height: 800, fontScale: 1)
			check(artwork <= (box ?? 0), "theWideArtworkGetsItsShareOfTheWholeWidth: \(artwork) does not fit at \(width)")
		}
		// Upright, nothing stands beside the column.
		check(RemoteMetrics.besideWidth(layout: .portrait, width: 390) == nil, "theWideArtworkGetsItsShareOfTheWholeWidth: upright")
	}

	// Wide, the artwork is centered in its share of the width. Sized to the whole share, it touched the titles beside it
	// on a tablet upright or an unfolded phone; it keeps the side margin on each side of its box.
	static func theWideArtworkKeepsAMarginBesideTheColumn() {
		for width in [673.0, 800, 841] {
			let box = RemoteMetrics.besideWidth(layout: .wide, width: width) ?? 0
			let artwork = RemoteMetrics.artworkHeight(layout: .wide, width: width, height: 1280, fontScale: 1)
			let margin = (box - artwork) / 2
			check(margin >= PlayerConstants.remoteHorizontalPadding, "theWideArtworkKeepsAMarginBesideTheColumn: \(margin) at \(width)")
		}
	}

	// Wide, the top bar stands above the artwork as couched, and the artwork keeps the side margin above and below.
	static func theWideChromeIsTheTopBarAndTheMargins() {
		let unmeasured = RemoteMetrics.chromeHeight(layout: .wide, fontScale: 1, topBarHeight: nil)
		check(unmeasured == 92, "theWideChromeIsTheTopBarAndTheMargins: \(unmeasured) before the first measure")
		let measured = RemoteMetrics.chromeHeight(layout: .wide, fontScale: 1, topBarHeight: 60)
		check(measured == 108, "theWideChromeIsTheTopBarAndTheMargins: \(measured) under a 60 bar")
	}

	// A film's poster on an 11 inch iPad on its side: the 420 square's box, the image 280 wide in it.
	static func wideAPosterKeepsItsShapeInTheSquare() {
		let box = RemoteMetrics.artworkBox(layout: .wide, width: 1194, height: 834, fontScale: 1, aspectRatio: 2.0 / 3.0)
		check(box == RemoteBox(width: 420, height: 420), "wideAPosterKeepsItsShapeInTheSquare: \(box)")
		let image = RemoteMetrics.imageSize(box: box, aspectRatio: 2.0 / 3.0)
		check(near(image.width, 280) && near(image.height, 420), "wideAPosterKeepsItsShapeInTheSquare: image \(image)")
	}

	// At a large text the top bar grows: measured at 120 in a 1000 x 500 window it leaves 332, not the 402 of the
	// artwork's share of the width.
	static func theWideArtworkGivesWayToATallTopBar() {
		let side = RemoteMetrics.artworkHeight(layout: .wide, width: 1000, height: 500, fontScale: 2, topBarHeight: 120)
		check(side == 332, "theWideArtworkGivesWayToATallTopBar: \(side)")
		let box = RemoteMetrics.artworkBox(
			layout: .wide, width: 1000, height: 500, fontScale: 2, aspectRatio: nil, topBarHeight: 120
		)
		check(box == RemoteBox(width: 332, height: 332), "theWideArtworkGivesWayToATallTopBar: \(box)")
	}

	// Five buttons and their gaps (340 upright) are wider than the column of a 375pt iPhone (327) or a 360dp phone
	// (312): the gap gives way, never a button. Wide from 600, the column is 0.55w - 48, 282 there, under the 372 the
	// 28 gap asks for.
	static func theTransportGapGivesWayOnANarrowColumn() {
		let upright = RemoteTransport.of(.portrait)
		let five = 2 * upright.side + 2 * upright.seek + upright.play
		check(abs(upright.fittingGap(width: 312, buttons: five, count: 5) - 13) < 1e-9, "theTransportGapGivesWayOnANarrowColumn: 312")
		check(abs(RemoteTransport.of(.wide).fittingGap(width: 282, buttons: five, count: 5) - 5.5) < 1e-9, "theTransportGapGivesWayOnANarrowColumn: wide")
		// With room, the design's gap; never below zero; one button has no gap to fit.
		check(upright.fittingGap(width: 363, buttons: five, count: 5) == PlayerConstants.remoteTransportGapPortrait, "theTransportGapGivesWayOnANarrowColumn: room")
		check(upright.fittingGap(width: 200, buttons: five, count: 5) == 0, "theTransportGapGivesWayOnANarrowColumn: floor")
		check(upright.fittingGap(width: 10, buttons: upright.play, count: 1) == upright.gap, "theTransportGapGivesWayOnANarrowColumn: one")
	}

	// Couched, the titles go up by the air above their capitals, into what the column leaves above itself and no further:
	// past the scrolling view's edge, they are cut.
	static func couchedTheTitlesRiseOnlyIntoFreeRoom() {
		// The column as tall as an image inset by 16: 16 above it, whatever its slots leave free inside.
		check(RemoteMetrics.titlesLiftRoom(viewport: 300, column: 268, slots: 0, gaps: 40) == 16, "couchedTheTitlesRiseOnlyIntoFreeRoom: unmeasured")
		check(RemoteMetrics.titlesLiftRoom(viewport: 300, column: 268, slots: 200, gaps: 40) == 16, "couchedTheTitlesRiseOnlyIntoFreeRoom: roomy")
		// Slots taller than the image take it, half above and half below.
		check(RemoteMetrics.titlesLiftRoom(viewport: 300, column: 268, slots: 250, gaps: 40) == 5, "couchedTheTitlesRiseOnlyIntoFreeRoom: tight")
		// The column fills the view, or scrolls: none.
		check(RemoteMetrics.titlesLiftRoom(viewport: 300, column: 268, slots: 300, gaps: 0) == 0, "couchedTheTitlesRiseOnlyIntoFreeRoom: full")
		check(RemoteMetrics.titlesLiftRoom(viewport: 300, column: 268, slots: 380, gaps: 0) == 0, "couchedTheTitlesRiseOnlyIntoFreeRoom: scrolling")
	}

	// The timer's time left has one height at every text size: it keeps its size there, and shrinks to it past it.
	static func theTimerStaysInItsHeight() {
		check(RemoteMetrics.timerLabelSize(scaled: 10, lineHeight: 12) == 10, "theTimerStaysInItsHeight: small")
		check(RemoteMetrics.timerLabelSize(scaled: 40, lineHeight: 52) == 10, "theTimerStaysInItsHeight: largest")
		check(RemoteMetrics.timerLabelSize(scaled: 40, lineHeight: 0) == 40, "theTimerStaysInItsHeight: no line")
	}

	static func aTintFromJsGivesTheScreenItsColors() {
		let colors = RemoteColors.of(top: "#1F3340", bottom: "#0e1a21", accent: "#C9A7FB")
		check(colors == RemoteColors(top: 0x1F3340, bottom: 0x0E1A21, accent: 0xC9A7FB), "aTintFromJsGivesTheScreenItsColors: \(colors)")
	}

	static func aMissingOrUnreadableTintFallsBackToTheNeutral() {
		let neutral = RemoteColors(
			top: PlayerConstants.remoteTintNeutralTop,
			bottom: PlayerConstants.remoteTintNeutralBottom,
			accent: PlayerConstants.remoteActiveColor
		)
		check(RemoteColors.of(top: nil, bottom: nil, accent: nil) == neutral, "aMissingOrUnreadableTintFallsBackToTheNeutral: nil")
		// Half a background is no background: both stops fall back together.
		let half = RemoteColors.of(top: "#1F3340", bottom: "teal", accent: "#112233")
		check(half == RemoteColors(top: neutral.top, bottom: neutral.bottom, accent: 0x112233), "aMissingOrUnreadableTintFallsBackToTheNeutral: half")
		check(RemoteColors.of(top: "#fff", bottom: "+12345", accent: "#C9A7FB00") == neutral, "aMissingOrUnreadableTintFallsBackToTheNeutral: unreadable")
	}

	static func theArtworkRequestCarriesTheCustomHeaders() {
		let server = ["X-Proxy-Auth": "server"]
		let own = ["X-Proxy-Auth": "own"]
		check(RemoteImageHeaders.of(own: own, server: server) == own, "theArtworkRequestCarriesTheCustomHeaders: own first")
		check(RemoteImageHeaders.of(own: nil, server: server) == server, "theArtworkRequestCarriesTheCustomHeaders: server")
		// An empty map is no headers, as on Android: the server's still apply.
		check(RemoteImageHeaders.of(own: [:], server: server) == server, "theArtworkRequestCarriesTheCustomHeaders: empty own")
		check(RemoteImageHeaders.of(own: nil, server: [:]) == nil, "theArtworkRequestCarriesTheCustomHeaders: none")
	}

	static func near(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 1e-9 }

	// Couched (validated by Gauvain on the 19/11 captures): two equal halves between the side margins and the
	// gutter, the image in its own shape, as large as its half and the band under the top bar leave it (an inset
	// above and below). Android's numbers, measured on the Medium_Phone emulator lying down, 914 x 363 within the
	// system bars.
	static func couchedTheImageTakesItsShapeInTheLeftHalf() {
		let name = "couchedTheImageTakesItsShapeInTheLeftHalf"
		check(RemoteMetrics.besideWidth(layout: .landscape, width: 914) == 421, "\(name): half")
		let cases: [(Double?, RemoteBox)] = [
			// An episode's wide image is as wide as its half.
			(16.0 / 9.0, RemoteBox(width: 421, height: 421.0 * 9 / 16)),
			// A poster is as tall as the band leaves: 363 - 44 - 2 x 16.
			(2.0 / 3.0, RemoteBox(width: 287.0 * 2 / 3, height: 287)),
			// No shape known, another server's media: the square the artwork always had.
			(nil, RemoteBox(width: 287, height: 287)),
		]
		for (ratio, expected) in cases {
			let box = RemoteMetrics.artworkBox(layout: .landscape, width: 914, height: 363, fontScale: 1, aspectRatio: ratio)
			check(near(box.width, expected.width), "\(name): width \(box.width) at \(String(describing: ratio))")
			check(near(box.height, expected.height), "\(name): height \(box.height) at \(String(describing: ratio))")
		}
		// A small phone, 640 x 360: halves of 284.
		let small = RemoteMetrics.artworkBox(layout: .landscape, width: 640, height: 360, fontScale: 1, aspectRatio: 16.0 / 9.0)
		check(near(small.width, 284), "\(name): small phone \(small.width)")
	}

	// Couched, the band is what the top bar leaves as it is measured: at an accessibility size the TV button outgrows
	// the 44 of the other buttons, and a fixed 44 pushed the image past its band (review of the 19/11). Before the
	// first measure, the 44 of its buttons. Twin: couchedTheBandIsWhatTheMeasuredTopBarLeaves in RemoteLayoutTest.kt.
	static func couchedTheBandIsWhatTheMeasuredTopBarLeaves() {
		let name = "couchedTheBandIsWhatTheMeasuredTopBarLeaves"
		let measured = RemoteMetrics.artworkBox(
			layout: .landscape, width: 914, height: 363, fontScale: 2, aspectRatio: 2.0 / 3.0, topBarHeight: 60
		)
		check(measured.height == 271, "\(name): \(measured.height), not 363 - 60 - 2 x 16")
		let unmeasured = RemoteMetrics.artworkBox(
			layout: .landscape, width: 914, height: 363, fontScale: 2, aspectRatio: 2.0 / 3.0, topBarHeight: nil
		)
		check(unmeasured.height == 287, "\(name): \(unmeasured.height) before the first measure")
	}

	// The compact technical info card is Android's: as wide at most, the label taking the same share of a line.
	// Twin: theCardKeepsTheSizesTheIphoneMirrors in TechInfoRowTest.kt asserts the same two numbers.
	static func theTechnicalInfoCardIsAndroids() {
		check(PlayerConstants.remoteTechnicalInfoMaxWidth == 320, "theTechnicalInfoCardIsAndroids: width")
		check(PlayerConstants.remoteTechnicalInfoLabelShare == 0.4, "theTechnicalInfoCardIsAndroids: label share")
	}

	// Couched, the text stands beside the image, not above or below it: a larger font leaves the image as it is (the
	// column scrolls instead). A shape that cannot be one is the square too.
	static func couchedTheImageIgnoresTheFontScaleAndAShapeThatIsNone() {
		let name = "couchedTheImageIgnoresTheFontScaleAndAShapeThatIsNone"
		let one = RemoteMetrics.artworkBox(layout: .landscape, width: 914, height: 363, fontScale: 1, aspectRatio: 2.0 / 3.0)
		let two = RemoteMetrics.artworkBox(layout: .landscape, width: 914, height: 363, fontScale: 2, aspectRatio: 2.0 / 3.0)
		check(one == two, "\(name): \(two) at 2.0 is not \(one)")
		let square = RemoteMetrics.artworkBox(layout: .landscape, width: 914, height: 363, fontScale: 1, aspectRatio: nil)
		for bad in [0.0, -1, .nan, .infinity] {
			let box = RemoteMetrics.artworkBox(layout: .landscape, width: 914, height: 363, fontScale: 1, aspectRatio: bad)
			check(box == square, "\(name): shape \(bad) gives \(box)")
		}
	}

	// Upright and wide, a wide image keeps the square; wide, a poster does too. Only an upright poster grows taller.
	static func uprightAndWideTheArtworkStaysASquare() {
		for (layout, w, h) in [(RemoteLayout.portrait, 390.0, 844.0), (.wide, 1180, 820)] {
			let side = RemoteMetrics.artworkHeight(layout: layout, width: w, height: h, fontScale: 1)
			let box = RemoteMetrics.artworkBox(layout: layout, width: w, height: h, fontScale: 1, aspectRatio: 16.0 / 9.0)
			check(box == RemoteBox(width: side, height: side), "uprightAndWideTheArtworkStaysASquare: \(layout) \(box)")
		}
		let wide = RemoteMetrics.artworkHeight(layout: .wide, width: 1180, height: 820, fontScale: 1)
		let poster = RemoteMetrics.artworkBox(layout: .wide, width: 1180, height: 820, fontScale: 1, aspectRatio: 2.0 / 3.0)
		check(poster == RemoteBox(width: wide, height: wide), "uprightAndWideTheArtworkStaysASquare: wide poster \(poster)")
	}

	// Upright, a poster stood in its square: 261 wide on a 440pt iPhone (440 x 860 in the safe area), with 466 of
	// height left by the rest of the screen. Its box now grows taller into that height, never narrower than the
	// square, and gives up what the titles take past their first lines, so the column does not scroll; below the
	// square only when they need it (uprightTheTitlesExtraLinesComeOutOfTheArtworkBelowItsSquare).
	static func uprightAPosterGrowsTallerThanItsSquare() {
		let name = "uprightAPosterGrowsTallerThanItsSquare"
		let poster = 2.0 / 3.0
		func box(_ w: Double, _ h: Double, _ shape: Double?, titlesExtra: Double = 0, scale: Double = 1) -> RemoteBox {
			RemoteMetrics.artworkBox(
				layout: .portrait, width: w, height: h, fontScale: scale, aspectRatio: shape, titlesExtra: titlesExtra
			)
		}
		func near(_ a: RemoteBox, _ b: RemoteBox) -> Bool { abs(a.width - b.width) < 1e-9 && abs(a.height - b.height) < 1e-9 }
		let phone = box(440, 860, poster)
		check(near(phone, RemoteBox(width: 392, height: 466)), "\(name): phone \(phone)")
		let image = RemoteMetrics.imageSize(box: phone, aspectRatio: poster)
		check(near(image, RemoteBox(width: 466 * poster, height: 466)), "\(name): phone image \(image)")
		let twoLines = box(440, 860, poster, titlesExtra: 26)
		check(near(twoLines, RemoteBox(width: 392, height: 440)), "\(name): title on two lines \(twoLines)")
		let tablet = box(800, 1232, poster)
		check(near(tablet, RemoteBox(width: 720, height: 838)), "\(name): tablet \(tablet)")
		// With no height to spare, at a larger text or in a shorter window, it keeps the square it had.
		for (w, h, extra, scale) in [(440.0, 700.0, 0.0, 1.0), (440, 860, 0, 3)] {
			let side = RemoteMetrics.artworkHeight(layout: .portrait, width: w, height: h, fontScale: scale)
			let kept = box(w, h, poster, titlesExtra: extra, scale: scale)
			check(near(kept, RemoteBox(width: side, height: side)), "\(name): no room \(w) x \(h) +\(extra) at \(scale)")
		}
		// A square image, or a shape that is none, keeps the square.
		for shape in [1.0, nil, 0, -1, .nan, .infinity] as [Double?] {
			let square = box(440, 860, shape)
			check(near(square, RemoteBox(width: 392, height: 392)), "\(name): shape \(String(describing: shape))")
		}
	}

	// On a short phone the square is already as tall as the rest of the screen leaves it, so a title on two lines had
	// nothing above the square to come out of: on an iPhone SE (375 x 647 in the safe area, square 253) the box kept its
	// 253 and the bottom row went 7 off the screen (10/12). The titles' extra lines now come out of the box, below the
	// square if they must, down to the artwork's minimum, whatever the image's shape: the controls stay on the screen.
	static func uprightTheTitlesExtraLinesComeOutOfTheArtworkBelowItsSquare() {
		let name = "uprightTheTitlesExtraLinesComeOutOfTheArtworkBelowItsSquare"
		let chrome = RemoteMetrics.chromeHeight(layout: .portrait, fontScale: 1)
		func box(_ w: Double, _ h: Double, _ shape: Double?, _ titlesExtra: Double) -> RemoteBox {
			RemoteMetrics.artworkBox(layout: .portrait, width: w, height: h, fontScale: 1, aspectRatio: shape, titlesExtra: titlesExtra)
		}
		for shape in [2.0 / 3.0, 1, 16.0 / 9.0, nil] as [Double?] {
			let b = box(375, 647, shape, 27)
			check(b == RemoteBox(width: 253, height: 226), "\(name): shape \(String(describing: shape)) gives \(b)")
			check(b.height + chrome + 27 <= 647, "\(name): shape \(String(describing: shape)) pushes the controls off")
		}
		// A tall phone's square had the height to spare: 200 of titles take it from 392 down to 266.
		check(box(440, 860, 2.0 / 3.0, 200) == RemoteBox(width: 392, height: 266), "\(name): tall phone")
		// Never under the artwork's minimum: past it, the column scrolls as before.
		let least = box(375, 647, 2.0 / 3.0, 200)
		check(least == RemoteBox(width: 253, height: PlayerConstants.remoteArtworkMin), "\(name): minimum \(least)")
		// On one line, the short phone keeps its square.
		check(box(375, 647, 2.0 / 3.0, 0) == RemoteBox(width: 253, height: 253), "\(name): one line")
	}

	// The failure and skip bands lie on the image, not on the square it sits in: a poster is narrower than its square,
	// a wide episode image shorter. Couched the box has the image's shape already; an unknown shape fills the box.
	static func theBandsLieOnTheImageNotOnItsSquare() {
		let name = "theBandsLieOnTheImageNotOnItsSquare"
		let square = RemoteBox(width: 300, height: 300)
		check(RemoteMetrics.imageSize(box: square, aspectRatio: 2.0 / 3.0) == RemoteBox(width: 200, height: 300), "\(name): poster")
		check(RemoteMetrics.imageSize(box: square, aspectRatio: 16.0 / 9.0) == RemoteBox(width: 300, height: 168.75), "\(name): wide")
		for bad in [nil, 0.0, -1, .nan, .infinity] as [Double?] {
			check(RemoteMetrics.imageSize(box: square, aspectRatio: bad) == square, "\(name): shape \(String(describing: bad))")
		}
		let couched = RemoteMetrics.artworkBox(layout: .landscape, width: 914, height: 363, fontScale: 1, aspectRatio: 2.0 / 3.0)
		let image = RemoteMetrics.imageSize(box: couched, aspectRatio: 2.0 / 3.0)
		check(near(image.width, couched.width) && near(image.height, couched.height), "\(name): couched \(image)")
	}

	// A failure is said on a veil over the image; under an image too narrow or too short for the message and its
	// capsule, on a panel as wide as the image's place.
	static func theFailureVeilNeedsRoom() {
		let cases: [(Double, Double, RemoteFailureLayout)] = [
			(280, 220, .veil), (279, 420, .panel), (420, 219, .panel), (96, 96, .panel), (420, 420, .veil), (280, 420, .veil),
		]
		for (width, height, expected) in cases {
			let given = RemoteFailureLayout.of(imageWidth: width, imageHeight: height)
			check(given == expected, "theFailureVeilNeedsRoom: \(width) x \(height) gives \(given)")
		}
	}

	// A long title at the largest text sizes: the panel gives the message as many lines as the veil, or it would cut what
	// says the send failed.
	static func thePanelSaysAsMuchAsTheVeil() {
		check(PlayerConstants.remoteFailurePanelMessageMaxLines == 3, "thePanelSaysAsMuchAsTheVeil: panel")
		check(PlayerConstants.remoteFailureMessageMaxLines == 3, "thePanelSaysAsMuchAsTheVeil: veil")
	}

	// Still too long, the message shrinks, but never under its size at 100 %: there, and below it, nothing shrinks.
	static func theFailureMessageNeverShrinksUnderItsPlainSize() {
		let cases: [(Double, Double)] = [(15, 1), (30, 0.5), (20, 0.75), (13, 1)]
		for (scaled, expected) in cases {
			let share = RemoteFailureLayout.messageMinShare(size: 15, scaled: scaled)
			check(share == expected, "theFailureMessageNeverShrinksUnderItsPlainSize: \(scaled) gives \(share)")
		}
	}

	// Without Play here the skip band stays on the image's bottom edge: the veil's text keeps clear of it, and the panel,
	// at the bottom of a square box a wide image does not fill, also clears the space under the image.
	static func theFailureKeepsClearOfTheSkipBand() {
		let cases: [(RemoteFailureLayout, Double, Double)] = [(.veil, 312, 44), (.panel, 312, 44), (.panel, 176, 112)]
		for (layout, image, expected) in cases {
			let room = layout.skipBandRoom(artworkHeight: 312, imageHeight: image)
			check(room == expected, "theFailureKeepsClearOfTheSkipBand: \(layout) over \(image) gives \(room)")
		}
	}

	// Over the artwork while the title and five lines fit in it at the text size asked for, else in the middle of the
	// screen. Its full width is always enough: a larger text only wraps.
	static func theTechnicalInfoLeavesAnArtworkTooSmallForIt() {
		let cases: [(Double, Double, Double, TechnicalInfoPlace)] = [
			(312, 312, 1, .artwork), (200, 160, 1, .artwork), (199, 160, 1, .screen), (200, 159, 1, .screen),
			(312, 312, 2, .screen), (340, 320, 2, .artwork),
			// The artwork at its minimum.
			(96, 96, 2, .screen),
			// A smaller text is no reason to go under the plain size.
			(180, 150, 0.85, .screen),
		]
		for (width, height, scale, expected) in cases {
			let place = TechnicalInfoPlace.of(asked: true, failure: nil, room: (width, height), textScale: scale)
			check(place == expected, "theTechnicalInfoLeavesAnArtworkTooSmallForIt: \(width) x \(height) at \(scale)")
		}
	}

	// The technical info card waits under the veil, its text would mix with the message's, and is back by itself once the
	// failure goes. The panel leaves it on the artwork; in the middle of the screen it would hide the panel and its
	// button, so it waits there too. Not asked for, it never shows.
	static func theTechnicalInfoWaitsForAFailureItWouldHide() {
		func shown(_ side: Double) -> [TechnicalInfoPlace?] {
			let failures: [RemoteFailureLayout?] = [nil, .veil, .panel, nil]
			return failures.map { TechnicalInfoPlace.of(asked: true, failure: $0, room: (side, side), textScale: 1) }
		}
		check(shown(312) == [.artwork, nil, .artwork, .artwork], "theTechnicalInfoWaitsForAFailureItWouldHide: \(shown(312))")
		check(shown(96) == [.screen, nil, nil, .screen], "theTechnicalInfoWaitsForAFailureItWouldHide: \(shown(96))")
		check(
			TechnicalInfoPlace.of(asked: false, failure: nil, room: (312, 312), textScale: 1) == nil,
			"theTechnicalInfoWaitsForAFailureItWouldHide: not asked"
		)
	}

	// The veil alone holds the contrast, WCAG's 4.5 for text, over a white image: before Android 12 nothing blurs it.
	static func theVeilKeepsWhiteTextReadableOnAWhiteImage() {
		let pixel = (255 * (1 - PlayerConstants.remoteFailureVeilOpacity)).rounded() / 255
		let contrast = 1.05 / (pow((pixel + 0.055) / 1.055, 2.4) + 0.05)
		check(contrast >= 4.5, "theVeilKeepsWhiteTextReadableOnAWhiteImage: \(contrast)")
		check(abs(contrast - 6.19) <= 0.01, "theVeilKeepsWhiteTextReadableOnAWhiteImage: \(contrast), not 6.19")
	}

	// The top bar's ink meets the margins, as measured on a couched iPhone 17 (19/11): the chevron's 44 box has 12.33
	// of air on its left, the dots of "more" 12.67 on their right; SF Symbols are not Android's icons, so these are
	// iOS's own. A track button's 22 icon keeps 11, not measured yet; the TV button's pill ends at its box.
	static func couchedTheTopBarsInkMeetsTheMargins() {
		let name = "couchedTheTopBarsInkMeetsTheMargins"
		check(RemoteMetrics.topBarInkInsets(end: .more) == (12.33, 12.67), "\(name): more")
		check(RemoteMetrics.topBarInkInsets(end: .trackButton) == (12.33, 11), "\(name): track button")
		check(RemoteMetrics.topBarInkInsets(end: .target) == (12.33, 0), "\(name): TV")
		// What ends the bar: "more" when it has a menu, else the last track button, else the TV.
		check(RemoteTopBarEnd.of(showsMore: true, trackButtons: 3) == .more, "\(name): ends on more")
		check(RemoteTopBarEnd.of(showsMore: false, trackButtons: 1) == .trackButton, "\(name): ends on a track button")
		check(RemoteTopBarEnd.of(showsMore: false, trackButtons: 0) == .target, "\(name): ends on the TV")
	}

	static func main() {
		theArtworkRequestCarriesTheCustomHeaders()
		aTallNarrowScreenTakesThePortraitLayout()
		aShortScreenTakesTheLandscapeLayout()
		aWideScreenPutsTheArtworkBesideTheControls()
		aFoldedThenUnfoldedPhoneChangesLayout()
		aShortNarrowWindowStandsUpright()
		theCouchedColumnHoldsTheTransport()
		theCouchedGutterGivesWayBeforeTheColumn()
		aNarrowSplitViewOnATabletIsPortrait()
		theArtworkShrinksBeforeAnythingIsCut()
		theUprightChromeMatchesTheMeasuredScreen()
		theArtworkNeverGoesUnderItsMinimum()
		uprightTheArtworkGrowsWithTheScreen()
		theArtworkIsNeverWiderThanItsColumn()
		theWideArtworkGetsItsShareOfTheWholeWidth()
		theWideArtworkKeepsAMarginBesideTheColumn()
		theWideChromeIsTheTopBarAndTheMargins()
		wideAPosterKeepsItsShapeInTheSquare()
		theWideArtworkGivesWayToATallTopBar()
		theTransportGapGivesWayOnANarrowColumn()
		couchedTheImageTakesItsShapeInTheLeftHalf()
		couchedTheImageIgnoresTheFontScaleAndAShapeThatIsNone()
		couchedTheBandIsWhatTheMeasuredTopBarLeaves()
		theTechnicalInfoCardIsAndroids()
		uprightAndWideTheArtworkStaysASquare()
		uprightAPosterGrowsTallerThanItsSquare()
		uprightTheTitlesExtraLinesComeOutOfTheArtworkBelowItsSquare()
		theBandsLieOnTheImageNotOnItsSquare()
		theFailureVeilNeedsRoom()
		thePanelSaysAsMuchAsTheVeil()
		theFailureMessageNeverShrinksUnderItsPlainSize()
		theFailureKeepsClearOfTheSkipBand()
		theTechnicalInfoLeavesAnArtworkTooSmallForIt()
		theTechnicalInfoWaitsForAFailureItWouldHide()
		theVeilKeepsWhiteTextReadableOnAWhiteImage()
		couchedTheTopBarsInkMeetsTheMargins()
		couchedTheTitlesRiseOnlyIntoFreeRoom()
		theTimerStaysInItsHeight()
		aTintFromJsGivesTheScreenItsColors()
		aMissingOrUnreadableTintFallsBackToTheNeutral()
		print("PASS: remote layout (\(cases) cases)")
	}
}
