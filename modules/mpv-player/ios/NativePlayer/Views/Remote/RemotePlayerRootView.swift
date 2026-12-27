#if os(iOS)
import SwiftUI

/// The remote player's screen. Its layout follows the window's size class (RemoteLayout): upright, the six slots
/// stand top to bottom; couched, the menus share a bar across the top, and the image fills the left half with the
/// titles, the bar and the transport in the right one; wide, the same bar, and the three centered beside the artwork.
/// Where each slot goes is RemoteArrangement's; the artwork's size is RemoteMetrics', so it shrinks before anything is cut.
struct RemotePlayerRootView: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize
	/// Measured: the image takes the height under it, and its TV button grows with the text size.
	@State private var topBarHeight: Double?
	/// Measured: the column's header, which the panel's list leaves in sight.
	@State private var headerHeight: CGFloat = PlayerConstants.remoteButtonSmall
	/// Measured: what the titles take past their first lines, which an upright poster gives up.
	@State private var titlesExtra: Double = 0
	/// Measured: the column's slots, which its gaps give way to (RemoteArrangement.fittingGaps).
	@State private var columnSlotsHeight: Double = 0

	private static let padding = CGFloat(PlayerConstants.remoteHorizontalPadding)
	private static let infoInset = CGFloat(PlayerConstants.remoteTechnicalInfoInset)
	private static let infoScreenInset = CGFloat(PlayerConstants.remoteTechnicalInfoScreenInset)

	/// What the TV does; read in the body, the screen follows each snapshot, the next episode and the engine's error.
	private var model: RemoteScreenModel { screen.model }

	/// The TV button's text: the TV's name, or that the session is coming back.
	private var targetName: String? {
		switch model.targetLabel {
		case let .name(name): return name
		case .reconnecting: return viewModel.str("reconnecting", "Reconnecting")
		}
	}

	var body: some View {
		GeometryReader { proxy in
			let width = Double(proxy.size.width)
			let height = Double(proxy.size.height)
			let layout = RemoteLayout.of(width: width, height: height)
			let box = RemoteMetrics.artworkBox(
				layout: layout, width: width, height: height, fontScale: fontScale,
				aspectRatio: viewModel.metadata?.artworkAspectRatio, topBarHeight: topBarHeight, titlesExtra: titlesExtra
			)
			let artwork = CGSize(width: box.width, height: box.height)
			let fitted = RemoteMetrics.imageSize(box: box, aspectRatio: viewModel.metadata?.artworkAspectRatio)
			let beside = RemoteMetrics.besideWidth(layout: layout, width: width).map { CGFloat($0) }
			let arrangement = RemoteArrangement.of(layout)
			// A failure is said on the image, or on a panel of its own when the image is too small.
			let failureLayout = model.failure.map { _ in
				RemoteFailureLayout.of(imageWidth: fitted.width, imageHeight: fitted.height)
			}
			// The card's room: couched the whole half, it centers on the image there; else the image.
			let infoRoom = layout == .landscape
				? (width: Double(beside ?? 0), height: height - (topBarHeight ?? PlayerConstants.remoteButtonSmall))
				: (width: box.width, height: box.height)
			// Its text keeps its size here, whatever the text size asked for.
			let infoPlace = TechnicalInfoPlace.of(
				asked: technicalInfoVisible, failure: failureLayout, room: infoRoom, textScale: 1
			)
			let infoWidth = CGFloat(infoRoom.width) - 2 * Self.infoInset
			let slots = Slots(
				layout: layout, artwork: artwork, image: CGSize(width: fitted.width, height: fitted.height),
				infoWidth: max(min(TechnicalInfoOverlay.compactMaxWidth, infoWidth), 0),
				failureLayout: failureLayout, infoPlace: infoPlace
			)

			VStack(spacing: 0) {
				if !arrangement.topBar.isEmpty {
					RemoteTopBar(viewModel: viewModel, screen: screen, targetName: targetName, model: model)
						.background {
							GeometryReader { bar in
								Color.clear.preference(key: RemoteTopBarHeightKey.self, value: bar.size.height)
							}
						}
				}

				HStack(spacing: 0) {
					if let slot = arrangement.beside {
						self.slot(slot, slots)
							.frame(width: beside)
							.frame(maxHeight: .infinity)
							.padding(.trailing, layout == .landscape ? CGFloat(RemoteMetrics.landscapeGutter(width: width)) : 0)
					}
					// The column fills the height it is given, so its free height lands where `spaces` says; taller
					// than the screen, the spacers shrink to nothing, the fixed gaps give way, and only then does the
					// column scroll. Couched, its slots are as tall as the image and centered on it: the titles level
					// with its top, the transport with its bottom.
					GeometryReader { viewport in
						let slotsHeight = layout == .landscape ? min(artwork.height, viewport.size.height) : viewport.size.height
						let gaps = arrangement.fittingGaps(viewport: Double(viewport.size.height), slots: columnSlotsHeight)
						// Couched, the title's capitals start level with the image's top, where there is room above them.
						let liftRoom = layout == .landscape ? CGFloat(RemoteMetrics.titlesLiftRoom(
							viewport: Double(viewport.size.height), column: Double(slotsHeight), slots: columnSlotsHeight, gaps: gaps.reduce(0, +)
						)) : nil
						ScrollView {
							RemoteColumnStack(arrangement: arrangement, gaps: gaps, height: slotsHeight) { item in
								slot(item, slots).background {
									GeometryReader { box in
										Color.clear.preference(key: RemoteColumnSlotsHeightKey.self, value: box.size.height)
									}
								}
								.modifier(RemoteCapsLift(room: item == .titles ? liftRoom : nil))
							}
							.frame(maxWidth: .infinity, minHeight: viewport.size.height)
						}
						.scrollBounceBehavior(.basedOnSize)
					}
					.frame(maxHeight: .infinity)
				}
				.frame(maxHeight: .infinity)

				ForEach(arrangement.bottom, id: \.self) { slot($0, slots) }
			}
			.padding(.horizontal, Self.padding)
			// In the middle of the screen, over the controls, when the artwork has no room for it.
			.overlay {
				if infoPlace == .screen {
					TechnicalInfoOverlay(
						viewModel: viewModel,
						compactWidth: max(min(TechnicalInfoOverlay.compactMaxWidth, proxy.size.width - 2 * Self.infoScreenInset), 0),
						reportsShown: false
					)
					.padding(.vertical, Self.infoScreenInset)
				}
			}
		}
		// The panel's list covers it: nothing of it is read under one.
		.accessibilityHidden(screen.place == .panel && screen.audioList.isShown)
		.overlay {
			if screen.place == .panel { RemotePanelList(viewModel: viewModel, screen: screen, top: headerHeight) }
		}
		.onPreferenceChange(RemoteHeaderHeightKey.self) { if $0 > 0 { headerHeight = $0 } }
		.onPreferenceChange(RemoteTopBarHeightKey.self) { topBarHeight = $0 > 0 ? Double($0) : nil }
		.onPreferenceChange(RemoteTitlesExtraKey.self) { titlesExtra = Double($0) }
		.onPreferenceChange(RemoteColumnSlotsHeightKey.self) { columnSlotsHeight = Double($0) }
		// Over the top bar, not in the stack: showing it moves nothing.
		.overlay(alignment: .top) { RemoteVolumeIndicatorView(indicator: screen.volumeIndicator, playOn: viewModel.targetIsPlayOn) }
		// The technical info panel is drawn in the artwork's slot, which a rotation moves: asked for here, the lines JS
		// writes of what the TV plays survive it.
		.onAppear { if technicalInfoVisible { viewModel.technicalInfoShown(true) } }
		.onChange(of: technicalInfoVisible) { viewModel.technicalInfoShown($0) }
		.onChange(of: screen.reduced) { reduced in
			guard reduced else { return }
			viewModel.showSubtitleSearch = false
			viewModel.showEpisodeList = false
		}
		.onDisappear { if technicalInfoVisible { viewModel.technicalInfoShown(false) } }
		// Tone 20 at the top to tone 10 at remoteTintGradientEnd, flat below; a new tint fades in.
		.background(
			LinearGradient(
				stops: [
					.init(color: remoteColor(screen.colors.top), location: 0),
					.init(color: remoteColor(screen.colors.bottom), location: PlayerConstants.remoteTintGradientEnd),
				],
				startPoint: .top,
				endPoint: .bottom
			)
			.ignoresSafeArea()
			.animation(.easeInOut(duration: PlayerConstants.remoteTintFadeMs / 1000), value: screen.colors)
		)
		.environment(\.remoteAccent, remoteColor(screen.colors.accent))
		.animation(.easeInOut(duration: PlayerConstants.remoteTintFadeMs / 1000), value: screen.colors.accent)
		.sheet(isPresented: $viewModel.showEpisodeList) {
			EpisodeListView(viewModel: viewModel)
		}
		// The subtitle menu's search, presented as the local player presents it.
		.sheet(isPresented: $viewModel.showSubtitleSearch) {
			SubtitleSearchView(viewModel: viewModel)
		}
		// A Play On device's navigation pad and text fields.
		.sheet(isPresented: $screen.showsControls) {
			RemoteScreenControlsPanel(viewModel: viewModel, screen: screen)
		}
		// Another device, or none, takes these no more.
		.onChange(of: model.controls) { if !$0.any { screen.showsControls = false } }
		// The audio screen's list, up as long as JS publishes one. Swiped away, it says so; taken away, it has nothing to.
		// The panel draws it inside itself: a sheet stands in the middle of the window.
		.sheet(isPresented: Binding(
			get: { screen.audioList.isShown && screen.place == .fullScreen },
			set: { shown in if !shown { screen.askList { $0.close() } } }
		)) {
			PlayerListPanel(viewModel: viewModel, screen: screen)
		}
	}

	private var technicalInfoVisible: Bool { viewModel.showTechnicalInfo && viewModel.capabilities.technicalInfo }

	/// What the slots are drawn at: the layout, the artwork's box, the image within it, the technical info card's width
	/// over it, where a failure is said and where the card is.
	private struct Slots {
		let layout: RemoteLayout
		let artwork: CGSize
		let image: CGSize
		let infoWidth: CGFloat
		let failureLayout: RemoteFailureLayout?
		let infoPlace: TechnicalInfoPlace?
	}

	/// One slot, alone in its place: the column, the side or the bottom band. The top bar draws its own three.
	@ViewBuilder
	private func slot(_ slot: RemoteSlot, _ slots: Slots) -> some View {
		let layout = slots.layout
		let artwork = slots.artwork
		let couched = layout == .landscape
		switch slot {
		case .header:
			RemoteHeader(viewModel: viewModel, screen: screen, model: model)
				.background {
					GeometryReader { header in
						Color.clear.preference(key: RemoteHeaderHeightKey.self, value: header.size.height)
					}
				}
		case .artwork:
			// A failure is said here, whatever the TV does, with Play here when it offers it.
			let failure = model.failure
			let playHere = model.canPlayHere ? viewModel.str("playHere", "Play on this device") : nil
			let failureLayout = slots.failureLayout
			let veiled = failureLayout == .veil
			let skipRoom = model.showsSkip && RemoteSkipBanner.shows(viewModel)
				? failureLayout?.skipBandRoom(artworkHeight: artwork.height, imageHeight: slots.image.height) ?? 0 : 0
			// A panel taller than the artwork's box grows the slot upwards while the skip band shows: around its middle, the
			// image and its band would come under the panel.
			ZStack(alignment: skipRoom > 0 && !couched ? .bottom : .center) {
				// The artwork's double tap seeks like the bar, so it rests when the bar does. A book has none: it would stop
				// at the chapter's edge, where the buttons go past it.
				RemoteArtwork(
					viewModel: viewModel, size: artwork, image: slots.image, blurred: veiled, empty: screen.audio?.emptyArtwork
				)
					.overlay { if model.seekEnabled && screen.audio?.skipsByAction != true { artworkTaps } }
				// Over the image and never over the titles or the controls; the skip band and the seek pill are drawn
				// over it. It waits under a failure's veil.
				if slots.infoPlace == .artwork {
					TechnicalInfoOverlay(viewModel: viewModel, compactWidth: slots.infoWidth, reportsShown: false)
						.padding(Self.infoInset)
						.frame(width: couched ? nil : artwork.width, height: couched ? nil : artwork.height)
				}
				Color.clear
					.overlay {
						if let failure, veiled {
							RemoteFailureVeil(message: failure, playHere: playHere, bottomRoom: skipRoom, onPlayHere: screen.playHere)
						}
					}
					.overlay { if model.seekEnabled { seekPill } }
					.overlay(alignment: .bottom) {
						// The segment skip rests with the bar too, as it did above it, and waits while Play here is there.
						RemoteSkipBanner(viewModel: viewModel, allowed: model.showsSkip)
							.remoteInert(!model.seekEnabled)
					}
					// On the image, not its square: a poster is narrower, a wide image shorter.
					.frame(width: slots.image.width, height: slots.image.height)
					.clipShape(RoundedRectangle(cornerRadius: 8))
					.frame(width: artwork.width, height: artwork.height)
				if let failure, !veiled {
					// At the bottom of the artwork's box, over the skip band when it shows; taller than the box, it grows the
					// slot rather than losing its button.
					RemoteFailurePanel(message: failure, playHere: playHere, onPlayHere: screen.playHere)
						.padding(.bottom, skipRoom)
						// Wide, the box beside the column has no gutter: the panel keeps the artwork's margin.
						.padding(.horizontal, layout == .wide ? Self.padding : 0)
						.frame(minHeight: artwork.height, alignment: .bottom)
				}
			}
			// Couched, the whole half: the panel centers on the image within it, wider than a poster.
			.frame(maxWidth: .infinity, maxHeight: couched ? .infinity : nil)
		case .titles:
			RemoteTitles(viewModel: viewModel, screen: screen)
				.frame(maxWidth: .infinity, alignment: .leading)
		case .bar:
			VStack(alignment: .leading, spacing: 8) {
				// The list the TV got is over and the phone knows what comes after it: offered, never counted down.
				if model.nextUpVisible, let next = viewModel.nextEpisode {
					RemoteNextUpCard(viewModel: viewModel, next: next, onContinue: screen.continueNextUp)
				}
				RemoteBar(viewModel: viewModel, screen: screen)
					.remoteInert(!model.seekEnabled, dimmed: model.barDimmed)
			}
		case .transport:
			RemoteTransportRow(
				viewModel: viewModel, screen: screen, layout: layout, spinner: model.playShowsSpinner,
				showsPreviousNext: model.showsPreviousNext, showsSeek: model.showsSeek
			)
				.remoteInert(!model.transportEnabled)
				.frame(maxWidth: .infinity)
		case .bottomRow:
			RemoteBottomRow(viewModel: viewModel, screen: screen, targetName: targetName, model: model)
		}
	}

	/// A double tap on a half of the artwork seeks back or forward; seekPill shows it on that half. The layer runs left
	/// to right in every language, so the tap's x is from the physical left edge (RemoteGestures.artworkTapSeek).
	private var artworkTaps: some View {
		GeometryReader { box in
			Color.clear
				.contentShape(Rectangle())
				.gesture(SpatialTapGesture(count: 2).onEnded { tap in
					let fraction = Double(tap.location.x / max(box.size.width, 1))
					viewModel.seekWithPill(forward: RemoteGestures.artworkTapSeek(xFraction: fraction) > 0)
				})
		}
		.environment(\.layoutDirection, .leftToRight)
	}

	/// The chrome's pill on the half that was tapped, over the technical info panel; touches go through it.
	private var seekPill: some View {
		ZStack {
			if let forward = viewModel.doubleTapSeekForward {
				HStack {
					if forward { Spacer() }
					DoubleTapSeekPill(
						forward: forward,
						seconds: forward ? viewModel.seekForwardSec : viewModel.seekBackwardSec
					)
					if !forward { Spacer() }
				}
				.id(forward)
				.transition(.opacity)
			}
		}
		.allowsHitTesting(false)
		.environment(\.layoutDirection, .leftToRight)
		.animation(.easeInOut(duration: 0.15), value: viewModel.doubleTapSeekForward)
	}

	/// The text's scale against the default size, as RemoteMetrics counts it: the body style at this Dynamic Type
	/// size over the body style at the default one.
	private var fontScale: Double {
		let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(dynamicTypeSize))
		return Double(UIFontMetrics(forTextStyle: .body).scaledValue(for: 100, compatibleWith: traits) / 100)
	}
}

/// The top bar's height, as laid out; 0 when there is none.
private struct RemoteTopBarHeightKey: PreferenceKey {
	static let defaultValue: CGFloat = 0

	static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
		value = max(value, nextValue())
	}
}

/// The column's header, as laid out; 0 when the top bar holds it.
private struct RemoteHeaderHeightKey: PreferenceKey {
	static let defaultValue: CGFloat = 0

	static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
		value = max(value, nextValue())
	}
}

/// The audio screen's list in the iPad's panel, `top` below its edge: it slides over the screen, darkened behind it.
private struct RemotePanelList: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	let top: CGFloat

	var body: some View {
		let shown = screen.audioList.isShown
		ZStack {
			if shown {
				Color.black.opacity(PlayerConstants.listScrimOpacity)
					.ignoresSafeArea()
					.contentShape(Rectangle())
					.onTapGesture { screen.askList { $0.close() } }
					.accessibilityHidden(true)
					.transition(.opacity)
				PlayerListPanel(viewModel: viewModel, screen: screen, inPanel: true)
					.padding(.top, top)
					.transition(.move(edge: .bottom))
			}
		}
		.animation(.easeInOut(duration: PlayerConstants.listSlideMs / 1000), value: shown)
	}
}

/// The next episode, at the end of the list the TV got: its image (asked for with the user's proxy headers), the
/// label, its titles, and Continue, which sends it. No countdown: the TV waits as long as the phone does.
private struct RemoteNextUpCard: View {
	@ObservedObject var viewModel: PlayerViewModel
	let next: NextEpisodeRecord
	let onContinue: () -> Void
	// Dynamic Type: each size grows with the text style it stands for, as Android's sp do.
	@ScaledMetric(relativeTo: .caption) private var labelSize: CGFloat = 12
	@ScaledMetric(relativeTo: .subheadline) private var titleSize: CGFloat = 15
	@ScaledMetric(relativeTo: .footnote) private var subtitleSize: CGFloat = 13

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			HStack(spacing: 12) {
				ZStack {
					if let uri = next.imageUrl, let url = URL(string: uri) {
						RemoteImage(url: url, headers: RemoteImageHeaders.of(own: nil, server: viewModel.imageHeaders)) {
							Color.white.opacity(0.08)
						}
						.scaledToFill()
					}
				}
				.frame(
					width: PlayerConstants.remoteNextUpImageWidth,
					height: PlayerConstants.remoteNextUpImageWidth * 9 / 16
				)
				.background(Color.white.opacity(0.08))
				.clipShape(RoundedRectangle(cornerRadius: 6))
				.accessibilityHidden(true)
				// Read as one by VoiceOver: "Next Episode", then the episode.
				VStack(alignment: .leading, spacing: 2) {
					Text(viewModel.str("nextEpisode", "Next Episode"))
						.font(.system(size: labelSize))
						.foregroundStyle(.white.opacity(0.7))
					Text(next.title)
						.font(.system(size: titleSize, weight: .semibold))
						.foregroundStyle(.white)
						.lineLimit(2)
					if let subtitle = next.subtitle {
						Text(subtitle)
							.font(.system(size: subtitleSize))
							.foregroundStyle(.white.opacity(0.7))
							.lineLimit(2)
					}
				}
				.accessibilityElement(children: .combine)
				.frame(maxWidth: .infinity, alignment: .leading)
			}
			RemotePillButton(label: viewModel.str("continueWatching", "Continue Watching"), action: onContinue)
		}
		.padding(.bottom, 4)
	}
}

/// A pill under a message: Continue under the next episode.
private struct RemotePillButton: View {
	let label: String
	let action: () -> Void

	var body: some View {
		Button(action: action) {
			Text(label)
				.font(.subheadline.weight(.semibold))
				.foregroundStyle(.white)
				.padding(.horizontal, 16)
				.frame(minHeight: PlayerConstants.remoteButtonSmall)
				.background(
					Capsule().fill(Color.white.opacity(PlayerConstants.remotePlayHereFillOpacity))
				)
		}
		.buttonStyle(.plain)
	}
}
#endif
