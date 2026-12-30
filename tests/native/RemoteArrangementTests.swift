import Foundation

// Where each layout puts the six slots of the remote screen (design §3.1, §3.2), and the transport's sizes.
// Same cases as Android's RemoteArrangementTest.
@main
enum RemoteArrangementTests {
	static var cases = 0

	static func check(_ ok: Bool, _ what: String) {
		cases += 1
		precondition(ok, what)
	}

	static func uprightStacksTheSixSlotsTopToBottom() {
		let a = RemoteArrangement.of(.portrait)
		check(a.column == [.header, .artwork, .titles, .bar, .transport, .bottomRow], "uprightStacksTheSixSlotsTopToBottom: column")
		check(a.topBar.isEmpty && a.beside == nil && a.bottom.isEmpty, "uprightStacksTheSixSlotsTopToBottom: nothing else")
	}

	// The large image on the left, the titles, the bar and the transport on the right (Gauvain, 19/11).
	static func couchedPutsTheMenusInTheTopBarAndTheRestBesideTheArtwork() {
		let a = RemoteArrangement.of(.landscape)
		let name = "couchedPutsTheMenusInTheTopBarAndTheRestBesideTheArtwork"
		check(a.topBar == [.header, .bottomRow], "\(name): top bar")
		check(a.beside == .artwork, "\(name): artwork")
		check(a.column == [.titles, .bar, .transport], "\(name): column")
		check(a.bottom.isEmpty, "\(name): bottom")
	}

	// A tablet on its side: the menus across the top as on a couched phone, nothing at the bottom (818).
	static func wideTakesTheCouchedTopBar() {
		let expected = RemoteArrangement(
			topBar: [.header, .bottomRow], beside: .artwork, column: [.titles, .bar, .transport], bottom: [], spaces: [0, 3]
		)
		check(RemoteArrangement.of(.wide) == expected, "wideTakesTheCouchedTopBar: \(RemoteArrangement.of(.wide))")
	}

	static func everyLayoutPlacesEachSlotOnce() {
		for layout in [RemoteLayout.portrait, .landscape, .wide] {
			let a = RemoteArrangement.of(layout)
			let placed = a.topBar + (a.beside.map { [$0] } ?? []) + a.column + a.bottom
			check(placed.map(\.rawValue).sorted() == RemoteSlot.allCases.map(\.rawValue).sorted(), "everyLayoutPlacesEachSlotOnce: \(layout)")
		}
	}

	// The pause and skip buttons stand a little further from the bar's times above them and the TV's row below them
	// than the other slots from each other (Gauvain, 09/12, on an iPhone held sideways with an episode image).
	static func theTransportStandsFurtherFromItsNeighbours() {
		let wider = PlayerConstants.remoteTransportSlotGap
		let common = PlayerConstants.remoteSlotGap
		check(wider > common, "theTransportStandsFurtherFromItsNeighbours: wider")
		for layout in [RemoteLayout.portrait, .landscape, .wide] {
			let a = RemoteArrangement.of(layout)
			check(a.gapAbove(0) == 0, "theTransportStandsFurtherFromItsNeighbours: \(layout) first")
			for i in 1..<a.column.count {
				let besideTransport = a.column[i] == .transport || a.column[i - 1] == .transport
				check(a.gapAbove(i) == (besideTransport ? wider : common), "theTransportStandsFurtherFromItsNeighbours: \(layout) \(a.column[i])")
			}
		}
	}

	// Couched on a 360dp phone held sideways (800 x 360), the column beside the image has 268 of room; a title on two
	// lines made its slots 229.3 tall, 269.3 with the gaps of 16 and 24, and it scrolled by 1.3 (10/12). The fixed gaps
	// now give way, all by the same share, before the column scrolls, and no slot shrinks; with room, or before the
	// slots are measured, they keep the design's sizes; never below zero, past which the column scrolls as before.
	static func theColumnsGapsGiveWayBeforeItScrolls() {
		let name = "theColumnsGapsGiveWayBeforeItScrolls"
		for layout in [RemoteLayout.portrait, .landscape, .wide] {
			let a = RemoteArrangement.of(layout)
			let design = a.column.indices.map { a.gapAbove($0) }
			check(a.fittingGaps(viewport: 1000, slots: 200) == design, "\(name): \(layout) room")
			check(a.fittingGaps(viewport: 268, slots: 0) == design, "\(name): \(layout) unmeasured")
			check(a.fittingGaps(viewport: 268, slots: 300) == design.map { _ in 0 }, "\(name): \(layout) floor")
		}
		let couched = RemoteArrangement.of(.landscape)
		let slots = 269.3 - 40
		let gaps = couched.fittingGaps(viewport: 268, slots: slots)
		check(abs(slots + gaps.reduce(0, +) - 268) < 1e-9, "\(name): couched total \(slots + gaps.reduce(0, +))")
		let share = (268 - slots) / 40
		for (i, gap) in gaps.enumerated() {
			check(abs(gap - couched.gapAbove(i) * share) < 1e-9, "\(name): couched gap \(i) \(gap)")
		}
	}

	// The column's free height, when the screen is taller than its slots: upright it splits above and below the
	// artwork, which floats in the middle of its zone while the titles, the bar, the transport and the TV's row stay
	// together at the bottom (as Spotify's player does).
	static func uprightLeavesTheFreeHeightAroundTheArtwork() {
		let a = RemoteArrangement.of(.portrait)
		check(
			a.spaces == [a.column.firstIndex(of: .artwork)!, a.column.firstIndex(of: .titles)!],
			"uprightLeavesTheFreeHeightAroundTheArtwork: \(a.spaces)"
		)
	}

	// As tall as the image: the titles level with its top, the transport with its bottom, the bar between.
	static func couchedSharesTheFreeHeightAroundTheBar() {
		let a = RemoteArrangement.of(.landscape)
		check(
			a.spaces == [a.column.firstIndex(of: .bar)!, a.column.firstIndex(of: .transport)!],
			"couchedSharesTheFreeHeightAroundTheBar: \(a.spaces)"
		)
	}

	// Above the titles and below the transport, by equal shares: the three stand together, level with the image.
	static func wideCentersTheGroupOnTheArtwork() {
		let a = RemoteArrangement.of(.wide)
		check(a.spaces == [0, a.column.count], "wideCentersTheGroupOnTheArtwork: \(a.spaces)")
	}

	static func theTransportKeepsTheChromeSizes() {
		for layout in [RemoteLayout.portrait, .landscape, .wide] {
			let t = RemoteTransport.of(layout)
			check([t.side, t.seek, t.play] == [44, 52, 68], "theTransportKeepsTheChromeSizes: \(layout)")
		}
	}

	static func theTransportGapNarrowsOnlyUpright() {
		check(RemoteTransport.of(.portrait).gap == 20, "theTransportGapNarrowsOnlyUpright: portrait")
		check(RemoteTransport.of(.landscape).gap == 28, "theTransportGapNarrowsOnlyUpright: landscape")
		check(RemoteTransport.of(.wide).gap == 28, "theTransportGapNarrowsOnlyUpright: wide")
	}

	static func subtitlesLightUpOnlyForARealTrack() {
		check(RemoteActive.subtitlesOn(selectedIndex: 3), "subtitlesLightUpOnlyForARealTrack: 3")
		check(RemoteActive.subtitlesOn(selectedIndex: 0), "subtitlesLightUpOnlyForARealTrack: 0")
		check(!RemoteActive.subtitlesOn(selectedIndex: -1), "subtitlesLightUpOnlyForARealTrack: off")
		check(!RemoteActive.subtitlesOn(selectedIndex: nil), "subtitlesLightUpOnlyForARealTrack: none chosen")
	}

	// The remote "more" menu holds what the remote capabilities leave of the local one: quality and chapters. An item
	// with neither opened an empty menu, so the button is not drawn.
	static func theMoreButtonShowsOnlyWithChaptersOrQualities() {
		check(!RemoteMore.shows(chapters: 0, qualities: 0), "theMoreButtonShowsOnlyWithChaptersOrQualities: neither")
		check(RemoteMore.shows(chapters: 3, qualities: 0), "theMoreButtonShowsOnlyWithChaptersOrQualities: chapters")
		check(RemoteMore.shows(chapters: 0, qualities: 2), "theMoreButtonShowsOnlyWithChaptersOrQualities: qualities")
	}

	// The audio screen's holds the technical info at least: always there.
	static func theAudioScreensMoreButtonAlwaysShows() {
		check(RemoteMore.shows(chapters: 0, qualities: 0, audio: true), "theAudioScreensMoreButtonAlwaysShows: audio")
		check(!RemoteMore.shows(chapters: 0, qualities: 0, audio: false), "theAudioScreensMoreButtonAlwaysShows: a video")
	}

	static func main() {
		uprightStacksTheSixSlotsTopToBottom()
		couchedPutsTheMenusInTheTopBarAndTheRestBesideTheArtwork()
		wideTakesTheCouchedTopBar()
		everyLayoutPlacesEachSlotOnce()
		theTransportStandsFurtherFromItsNeighbours()
		theColumnsGapsGiveWayBeforeItScrolls()
		uprightLeavesTheFreeHeightAroundTheArtwork()
		couchedSharesTheFreeHeightAroundTheBar()
		wideCentersTheGroupOnTheArtwork()
		theTransportKeepsTheChromeSizes()
		theTransportGapNarrowsOnlyUpright()
		subtitlesLightUpOnlyForARealTrack()
		theMoreButtonShowsOnlyWithChaptersOrQualities()
		theAudioScreensMoreButtonAlwaysShows()
		print("PASS: remote arrangement (\(cases) cases)")
	}
}
