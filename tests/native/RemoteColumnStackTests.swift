import AppKit
import SwiftUI

// The upright column at the largest text sizes, laid out by the Mac's SwiftUI with an iPhone SE's window and iOS's text
// sizes. The artwork gives up what the titles take past their first lines, and the titles' height depends on the room the
// artwork leaves: a title cut for want of room says it needs none, the artwork grows back, and the screen lays itself out
// without end. RemotePlayerRootView's two measures are wired here as it wires them.
@main
enum RemoteColumnStackTests {
	static var cases = 0

	static func check(_ ok: Bool, _ what: String) {
		cases += 1
		precondition(ok, what)
	}

	/// iOS's text sizes: the body's scale, and the titles' two sizes as RemoteTitles scales them.
	struct TextSize {
		let name: String
		let scale: Double
		let title: CGFloat
		let subtitle: CGFloat
		static let ax4 = TextSize(name: "AX4", scale: 28 / 11, title: 46.5, subtitle: 37.5)
		static let ax5 = TextSize(name: "AX5", scale: 31 / 11, title: 52, subtitle: 43.5)
	}

	/// What plays, and how tall its bar and its bottom row are at each size, the artwork's box and the titles aside.
	struct Playing {
		let name: String
		let title: String
		let subtitle: String
		let bar: CGFloat
		let bottomRow: CGFloat
		let size: TextSize
		/// The artwork's width over its height: a cover's square, unless said.
		var aspectRatio = 1.0
		/// The heart, or the bookmark, beside the titles, which a film does not have.
		var trailing = PlayerConstants.remoteButtonSmall + PlayerConstants.audioTrailingGap
	}

	final class Probe {
		var passes = 0
		var slots: [RemoteSlot: CGFloat] = [:]
		/// A settled column takes three or four. Past it the measures are no longer answered, so one that never settles
		/// ends the test: an iPhone goes on for ever, the Mac's SwiftUI gives up after some 25.
		static let mostPasses = 10
		var stuck: Bool { passes >= Probe.mostPasses }
	}

	struct TitlesExtraKey: PreferenceKey {
		static let defaultValue: CGFloat = 0
		static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
	}

	struct Titles: View {
		let playing: Playing
		var lines: Int? = 2

		var body: some View {
			VStack(alignment: .leading, spacing: 4) {
				Text(playing.title).font(.system(size: playing.size.title, weight: .bold)).lineLimit(lines)
				Text(playing.subtitle).font(.system(size: playing.size.subtitle)).lineLimit(lines)
			}
			.padding(.trailing, playing.trailing)
			.frame(maxWidth: .infinity, alignment: .leading)
		}
	}

	struct Screen: View {
		let playing: Playing
		let firstLines: CGFloat
		let probe: Probe
		@State private var titlesExtra: Double = 0
		@State private var slotsHeight: Double = 0

		var body: some View {
			GeometryReader { proxy in
				let _ = (probe.passes += 1)
				let height = Double(proxy.size.height)
				let arrangement = RemoteArrangement.of(.portrait)
				let box = RemoteMetrics.artworkBox(
					layout: .portrait, width: Double(proxy.size.width), height: height, fontScale: playing.size.scale,
					aspectRatio: playing.aspectRatio, titlesExtra: titlesExtra
				)
				ScrollView {
					RemoteColumnStack(
						arrangement: arrangement, gaps: arrangement.fittingGaps(viewport: height, slots: slotsHeight),
						height: proxy.size.height
					) { item in
						slot(item, artwork: box).background {
							GeometryReader { measured in
								let _ = (probe.slots[item] = measured.size.height)
								Color.clear.preference(key: RemoteColumnSlotsHeightKey.self, value: measured.size.height)
							}
						}
					}
				}
				.padding(.horizontal, PlayerConstants.remoteHorizontalPadding)
			}
			.onPreferenceChange(TitlesExtraKey.self) { if !probe.stuck { titlesExtra = Double($0) } }
			.onPreferenceChange(RemoteColumnSlotsHeightKey.self) { if !probe.stuck { slotsHeight = Double($0) } }
		}

		@ViewBuilder
		private func slot(_ item: RemoteSlot, artwork: RemoteBox) -> some View {
			switch item {
			case .header: Color.clear.frame(height: PlayerConstants.remoteButtonSmall)
			case .artwork: Color.clear.frame(width: artwork.width, height: artwork.height)
			case .titles:
				Titles(playing: playing).background {
					GeometryReader { box in
						let extra = box.size.height - firstLines
						Color.clear.preference(key: TitlesExtraKey.self, value: extra >= 1 ? extra : 0)
					}
				}
			case .bar: Color.clear.frame(height: playing.bar)
			case .transport: Color.clear.frame(height: PlayerConstants.remoteButtonPlay)
			case .bottomRow: Color.clear.frame(height: playing.bottomRow)
			}
		}
	}

	/// The titles' height in a column as wide as the screen's, with all the room they want.
	static func titlesHeight(_ playing: Playing, lines: Int, width: CGFloat) -> CGFloat {
		let titles = Titles(playing: playing, lines: lines).frame(width: width - 2 * PlayerConstants.remoteHorizontalPadding)
		return NSHostingView(rootView: titles.fixedSize(horizontal: false, vertical: true)).fittingSize.height
	}

	@MainActor
	static func theColumnSettlesWithItsTitlesWhole(_ playing: Playing) {
		let name = "theColumnSettlesWithItsTitlesWhole: \(playing.name) \(playing.size.name)"
		let window = CGSize(width: 375, height: 647)
		let whole = titlesHeight(playing, lines: 2, width: window.width)
		let firstLines = titlesHeight(playing, lines: 1, width: window.width)
		check(whole > firstLines + 1, "\(name): the title takes a second line, or the case proves nothing")

		let probe = Probe()
		let host = NSHostingView(rootView: Screen(playing: playing, firstLines: firstLines, probe: probe)
			.environment(\.displayScale, 2))
		host.frame = CGRect(origin: .zero, size: window)
		let holder = NSWindow(contentRect: host.frame, styleMask: .borderless, backing: .buffered, defer: true)
		holder.isReleasedWhenClosed = false
		holder.contentView = host
		// Half a second at most: a settled column does nothing in it.
		let end = Date().addingTimeInterval(0.5)
		while Date() < end && !probe.stuck {
			host.layoutSubtreeIfNeeded()
			RunLoop.main.run(until: Date().addingTimeInterval(0.01))
		}
		check(!probe.stuck, "\(name): still laying itself out after \(probe.passes) passes")
		let titles = probe.slots[.titles] ?? 0
		check(abs(titles - whole) < 1, "\(name): titles \(titles) tall, \(whole) whole")
		let artwork = Double(probe.slots[.artwork] ?? 0)
		check(artwork >= PlayerConstants.remoteArtworkMin - 0.5, "\(name): artwork \(artwork)")
	}

	@MainActor
	static func main() {
		_ = NSApplication.shared
		for (size, bar, bottomRow) in [(TextSize.ax4, 103.0, 44.0), (.ax5, 110, 48)] {
			theColumnSettlesWithItsTitlesWhole(Playing(
				name: "film", title: "Le Seigneur des anneaux : La Communauté de l'anneau", subtitle: "2001",
				bar: bar, bottomRow: bottomRow, size: size, aspectRatio: 2.0 / 3, trailing: 0
			))
		}
		for (size, bar) in [(TextSize.ax4, 103.0), (.ax5, 110)] {
			theColumnSettlesWithItsTitlesWhole(Playing(
				name: "music", title: "Lever du jour", subtitle: "Aurore", bar: bar, bottomRow: 44, size: size
			))
		}
		// A book's bar has its chapter's line, and its bottom row the speed.
		for (size, bar, bottomRow) in [(TextSize.ax4, 153.0, 58.0), (.ax5, 167, 65)] {
			theColumnSettlesWithItsTitlesWhole(Playing(
				name: "book", title: "Un titre moyen ici", subtitle: "Aurore", bar: bar, bottomRow: bottomRow, size: size
			))
		}
		print("RemoteColumnStackTests: \(cases) checks passed")
	}
}
