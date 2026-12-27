#if os(iOS)
import SwiftUI

// The remote screen's six slots (design §3.1), which RemotePlayerRootView places by RemoteArrangement. Twin:
// RemoteSlots.kt.

/// 0xRRGGBB as a color.
func remoteColor(_ rgb: UInt32) -> Color {
	Color(
		red: Double((rgb >> 16) & 0xFF) / 255,
		green: Double((rgb >> 8) & 0xFF) / 255,
		blue: Double(rgb & 0xFF) / 255
	)
}

/// What is on or connected: icon and text, with a dot under the icon (design §3.3). The artwork's accent, set by
/// RemotePlayerRootView from the tint; remoteActiveColor until there is one.
private struct RemoteAccentKey: EnvironmentKey {
	static let defaultValue = remoteColor(PlayerConstants.remoteActiveColor)
}

extension EnvironmentValues {
	var remoteAccent: Color {
		get { self[RemoteAccentKey.self] }
		set { self[RemoteAccentKey.self] = newValue }
	}
}

private let remoteButton = CGFloat(PlayerConstants.remoteButtonSmall)

/// Header: the chevron that closes the screen without stopping the TV, the iPad panel's full screen button, and the
/// "more" menu.
struct RemoteHeader: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	let model: RemoteScreenModel

	var body: some View {
		HStack(spacing: 0) {
			RemoteChevron(viewModel: viewModel)
			Spacer(minLength: 0)
			// The panel is always upright: the top bar of the other layouts has no need of it.
			if screen.place == .panel { RemoteFullScreenButton(viewModel: viewModel, action: screen.askFullScreen) }
			if model.showsMoreMenu { RemoteMoreButton(viewModel: viewModel, screen: screen) }
		}
	}
}

/// The artwork, whole, in the box RemoteMetrics gives (a square, or couched the image's own shape); the image at
/// `image`, its own size in the box, with its own corners; `blurred` under the veil of a failure. Twin: RemoteArtwork
/// in RemoteSlots.kt.
struct RemoteArtwork: View {
	@ObservedObject var viewModel: PlayerViewModel
	let size: CGSize
	let image: CGSize
	let blurred: Bool
	/// What the audio screen draws when there is no artwork; nil over a TV's video, which leaves the place empty.
	let empty: AudioEmptyArtwork?

	var body: some View {
		ZStack {
			if let uri = viewModel.metadata?.artworkUri, let url = URL(string: uri) {
				RemoteImage(
				url: url,
				headers: RemoteImageHeaders.of(own: viewModel.metadata?.artworkHeaders, server: viewModel.imageHeaders)
			) {
					Color.white.opacity(0.08)
				}
				.scaledToFit()
				.frame(width: image.width, height: image.height)
				// Opaque: the blur would fade the image's edges otherwise.
				.blur(radius: blurred ? PlayerConstants.remoteFailureBlurRadius : 0, opaque: blurred)
				.clipShape(RoundedRectangle(cornerRadius: 8))
			} else if let empty {
				Color.white.opacity(0.08)
					.overlay {
						Image(systemName: empty == .book ? "book.closed.fill" : "music.note")
							.resizable()
							.scaledToFit()
							.foregroundStyle(.white.opacity(PlayerConstants.audioEmptyArtworkOpacity))
							.frame(width: emptySide, height: emptySide)
					}
					.frame(width: image.width, height: image.height)
					.clipShape(RoundedRectangle(cornerRadius: 8))
			}
		}
		.frame(width: size.width, height: size.height)
		.clipShape(RoundedRectangle(cornerRadius: 8))
		.accessibilityHidden(true)
	}

	private var emptySide: CGFloat { min(image.width, image.height) * PlayerConstants.audioEmptyArtworkShare }
}

/// Skip the segment the TV is in, as a band across the bottom of the artwork: the artwork's whole width, so a long
/// label in any language stays on one line (cut with an ellipsis past it; VoiceOver reads it whole). Hidden in auto
/// mode, where the TV skips by itself, and while `allowed` is false. It fades in and out without moving the screen, the
/// artwork being there in every layout.
struct RemoteSkipBanner: View {
	@ObservedObject var viewModel: PlayerViewModel
	let allowed: Bool

	/// Whether the TV is in a segment the band offers to skip.
	static func shows(_ viewModel: PlayerViewModel) -> Bool {
		viewModel.activeSegment.map { $0.skipMode != "auto" } ?? false
	}

	var body: some View {
		let segment = allowed && Self.shows(viewModel) ? viewModel.activeSegment : nil
		ZStack {
			if let segment {
				RemoteArtworkBand(label: viewModel.skipLabel(for: segment.type), icon: "forward.fill") {
					viewModel.skipActiveSegment()
				}
				.transition(.opacity)
			}
		}
		.animation(.easeInOut(duration: 0.2), value: segment?.startSec)
	}
}

/// A failure said over the image: the veil, the message in its middle and Play here under it when it offers it, in
/// every layout. Play here never rests with the bar: a failed send often leaves the TV stopped, the bar resting. The
/// capsule is laid out first and the message takes what height is left, cut with an ellipsis. Twin: RemoteFailureVeil
/// in RemoteSlots.kt.
struct RemoteFailureVeil: View {
	let message: String
	let playHere: String?
	/// Kept free under the text, for the skip band.
	let bottomRoom: CGFloat
	let onPlayHere: () -> Void
	@ScaledMetric(relativeTo: .headline) private var size = CGFloat(PlayerConstants.remoteFailureMessageSize)

	var body: some View {
		ZStack {
			// The double tap on the artwork goes through it.
			Color.black.opacity(PlayerConstants.remoteFailureVeilOpacity)
				.allowsHitTesting(false)
			VStack(spacing: PlayerConstants.remoteFailureVeilGap) {
				Text(message)
					.font(.system(size: size, weight: .semibold))
					.lineSpacing(remoteLeading(
						size, .semibold, PlayerConstants.remoteFailureMessageLine / PlayerConstants.remoteFailureMessageSize
					))
					.foregroundStyle(.white)
					.multilineTextAlignment(.center)
					.lineLimit(PlayerConstants.remoteFailureMessageMaxLines)
					.minimumScaleFactor(CGFloat(RemoteFailureLayout.messageMinShare(
						size: PlayerConstants.remoteFailureMessageSize, scaled: Double(size)
					)))
					.frame(maxWidth: PlayerConstants.remoteFailureMessageMaxWidth)
					.allowsHitTesting(false)
				if let playHere {
					RemotePlayHereCapsule(label: playHere, fill: .white, ink: .black, action: onPlayHere)
						.layoutPriority(1)
				}
			}
			.padding(PlayerConstants.remoteFailureVeilGap)
			.padding(.bottom, bottomRoom)
		}
	}
}

/// The same failure where the image is too small for the veil (RemoteFailureLayout): a panel of its own, as wide as the
/// place it is given. Twin: RemoteFailurePanel in RemoteSlots.kt.
struct RemoteFailurePanel: View {
	let message: String
	let playHere: String?
	let onPlayHere: () -> Void
	@ScaledMetric(relativeTo: .subheadline) private var size = CGFloat(PlayerConstants.remoteFailurePanelMessageSize)

	var body: some View {
		VStack(spacing: PlayerConstants.remoteFailurePanelGap) {
			Text(message)
				.font(.system(size: size))
				.lineSpacing(remoteLeading(
					size, .regular, PlayerConstants.remoteFailurePanelMessageLine / PlayerConstants.remoteFailurePanelMessageSize
				))
				.foregroundStyle(.white)
				.multilineTextAlignment(.center)
				.lineLimit(PlayerConstants.remoteFailurePanelMessageMaxLines)
				.minimumScaleFactor(CGFloat(RemoteFailureLayout.messageMinShare(
					size: PlayerConstants.remoteFailurePanelMessageSize, scaled: Double(size)
				)))
			if let playHere {
				RemotePlayHereCapsule(
					label: playHere, fill: .white.opacity(PlayerConstants.remotePlayHereFillOpacity), ink: .white, action: onPlayHere
				)
				.layoutPriority(1)
			}
		}
		.padding(PlayerConstants.remoteFailurePanelPadding)
		.frame(maxWidth: .infinity)
		.background(
			Color.black.opacity(PlayerConstants.remoteFailurePanelOpacity),
			in: RoundedRectangle(cornerRadius: PlayerConstants.remoteFailurePanelRadius)
		)
	}
}

/// What to add between two lines of the system font at `size` so each takes `share` of its size.
private func remoteLeading(_ size: CGFloat, _ weight: UIFont.Weight, _ share: Double) -> CGFloat {
	max(size * CGFloat(share) - UIFont.systemFont(ofSize: size, weight: weight).lineHeight, 0)
}

/// Play here: a triangle and its label, on one line, shrunk to half its size before it takes a second one.
private struct RemotePlayHereCapsule: View {
	let label: String
	let fill: Color
	let ink: Color
	let action: () -> Void
	@ScaledMetric(relativeTo: .callout) private var size = CGFloat(PlayerConstants.remotePlayHereLabelSize)

	var body: some View {
		Button(action: action) {
			HStack(spacing: PlayerConstants.remotePlayHereIconGap) {
				Image(systemName: "play.fill")
					.font(.system(size: 13, weight: .semibold))
					.accessibilityHidden(true)
				ViewThatFits(in: .horizontal) {
					text(size)
					// As wide as the capsule lets it be, and there only if the label fits it at its smallest size.
					text(size * PlayerConstants.remotePlayHereLabelMinShare)
						.hidden()
						.frame(maxWidth: .infinity, minHeight: UIFont.systemFont(ofSize: size, weight: .semibold).lineHeight)
						.overlay(text(size).minimumScaleFactor(PlayerConstants.remotePlayHereLabelMinShare))
					text(size, lines: PlayerConstants.remotePlayHereMaxLines)
						// A word longer than its line still shrinks rather than being cut.
						.minimumScaleFactor(PlayerConstants.remotePlayHereLabelMinShare)
				}
			}
			.foregroundStyle(ink)
			.padding(.leading, PlayerConstants.remotePlayHereStart)
			.padding(.trailing, PlayerConstants.remotePlayHereEnd)
			.padding(.vertical, 8)
			.frame(minHeight: remoteButton)
			.background(fill, in: RoundedRectangle(cornerRadius: PlayerConstants.remotePlayHereRadius))
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.accessibilityLabel(label)
	}

	private func text(_ size: CGFloat, lines: Int = 1) -> some View {
		Text(label)
			.font(.system(size: size, weight: .semibold))
			.lineLimit(lines)
			.multilineTextAlignment(.center)
			.truncationMode(.tail)
	}
}

/// The skip's band across the artwork's width: one line, cut with an ellipsis past it.
private struct RemoteArtworkBand: View {
	let label: String
	let icon: String
	let action: () -> Void

	var body: some View {
		Button(action: action) {
			HStack(spacing: 6) {
				Text(label)
					.font(.subheadline.weight(.semibold))
					.lineLimit(1)
					.truncationMode(.tail)
				Image(systemName: icon)
					.font(.system(size: 12, weight: .semibold))
					.accessibilityHidden(true)
			}
			.foregroundStyle(.white)
			.padding(.horizontal, 12)
			.frame(maxWidth: .infinity, minHeight: PlayerConstants.remoteSkipBannerHeight)
			.remoteSmokedGlass()
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
	}
}

extension View {
	/// Smoked glass over the artwork: dark enough for white text on any image.
	fileprivate func remoteSmokedGlass() -> some View {
		background(Color.black.opacity(0.35))
			.background(.ultraThinMaterial)
			.environment(\.colorScheme, .dark)
	}
}

/// Title and subtitle, left-aligned, two lines each at most.
struct RemoteTitles: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	// Dynamic Type: each size grows with the text style it stands for, as Android's sp do.
	@ScaledMetric(relativeTo: .title2) private var titleSize = Self.titleBaseSize
	@ScaledMetric(relativeTo: .subheadline) private var subtitleSize: CGFloat = 15
	fileprivate static let titleBaseSize: CGFloat = 22
	private static let gap: CGFloat = 4

	var body: some View {
		HStack(spacing: PlayerConstants.audioTrailingGap) {
			texts
			if let trailing = screen.audio?.trailing {
				Spacer(minLength: 0)
				RemoteTrailingButton(viewModel: viewModel, trailing: trailing, send: screen.sendAudio)
			}
		}
		// What they take past their first lines: an upright poster gives it up (RemoteMetrics.artworkBox). Under a
		// point it is the text's rounding, not a line.
		.background {
			GeometryReader { box in
				let extra = box.size.height - firstLines
				Color.clear.preference(key: RemoteTitlesExtraKey.self, value: extra >= 1 ? extra : 0)
			}
		}
	}

	private var texts: some View {
		VStack(alignment: .leading, spacing: Self.gap) {
			Text(viewModel.metadata?.title ?? "")
				.font(.system(size: titleSize, weight: .bold))
				.foregroundStyle(.white)
				.lineLimit(2)
			if let subtitle = viewModel.metadata?.subtitle {
				Text(subtitle)
					.font(.system(size: subtitleSize))
					.foregroundStyle(.white.opacity(0.7))
					.lineLimit(2)
			}
		}
	}

	/// The titles on one line each: the title, and the subtitle under it when there is one.
	private var firstLines: CGFloat {
		let title = UIFont.systemFont(ofSize: titleSize, weight: .bold).lineHeight
		guard viewModel.metadata?.subtitle != nil else { return title }
		return title + Self.gap + UIFont.systemFont(ofSize: subtitleSize).lineHeight
	}
}

/// Lifts the titles by the air above the title's capitals, so the capitals start where the slot does, and no further than
/// `room` (RemoteMetrics.titlesLiftRoom); nil lifts nothing. Around the slot's measure, not under it: the room is
/// reckoned from that measure, and the two would answer each other without end.
struct RemoteCapsLift: ViewModifier {
	let room: CGFloat?
	@ScaledMetric(relativeTo: .title2) private var titleSize = RemoteTitles.titleBaseSize

	init(room: CGFloat?) { self.room = room }

	func body(content: Content) -> some View {
		content.padding(.top, room.map { -min(air, $0) } ?? 0)
	}

	/// The first line's box starts the font's ascender above its baseline, its capitals capHeight above it.
	private var air: CGFloat {
		let font = UIFont.systemFont(ofSize: titleSize, weight: .bold)
		return max(font.ascender - font.capHeight, 0)
	}
}

/// The heart, or a book's bookmark, on the right of the audio screen's titles: full and in the active color while on.
private struct RemoteTrailingButton: View {
	let viewModel: PlayerViewModel
	let trailing: AudioTrailing
	let send: ([String: Any]) -> Void
	@Environment(\.remoteAccent) private var accent

	var body: some View {
		switch trailing {
		case .favorite(let on):
			button("heart", on: on) { send(["type": "favorite"]) }
				.accessibilityLabel(
					on ? viewModel.str("unfavorite", "Remove from favorites") : viewModel.str("favorite", "Add to favorites")
				)
		case .bookmark(let on):
			button("bookmark", on: on) { send(["type": "bookmark"]) }
				.accessibilityLabel(AudioScreenContent.bookmarkName(
					on: on, add: viewModel.str("bookmark", "Add a bookmark here"),
					added: viewModel.str("bookmarkAdded", "Bookmark added")
				))
		}
	}

	private func button(_ symbol: String, on: Bool, action: @escaping () -> Void) -> some View {
		Button(action: action) {
			Image(systemName: on ? "\(symbol).fill" : symbol)
				.font(.system(size: 22, weight: .semibold))
				.foregroundStyle(on ? accent : .white)
				.frame(width: remoteButton, height: remoteButton)
				.contentShape(Rectangle())
		}
	}
}

/// What RemoteTitles take past their first lines, which RemotePlayerRootView hands to RemoteMetrics.artworkBox.
struct RemoteTitlesExtraKey: PreferenceKey {
	static let defaultValue: CGFloat = 0

	static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
		value = max(value, nextValue())
	}
}

/// The bar, the local chrome's: chapter name, the bar with its marks and thumbnail bubble, elapsed on the left,
/// "Ends at" and the duration on the right, or the audio screen's times. A book's chapter is JS's, never the view
/// model's: the bar is one chapter long. The segment skip is a band on the artwork, RemoteSkipBanner.
struct RemoteBar: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState

	var body: some View {
		VStack(alignment: .leading, spacing: 6) {
			if let chapter = screen.audio?.chapterLine {
				RemoteChapterLine(viewModel: viewModel, chapter: chapter) {
					screen.sendAudio(["type": "listOpen", "list": "chapters"])
				}
			} else {
				CurrentChapterLabel(viewModel: viewModel, time: viewModel.time)
			}
			PlayerBottomBar(
				viewModel: viewModel, time: viewModel.time, showsDuration: true,
				bubbleHeight: CGFloat(PlayerConstants.remoteTrickplayBubbleHeight),
				audioTimes: screen.audio.map { AudioBarTimes(note: $0.barNote, atSpeed: $0.barAtSpeed) }
			)
		}
	}
}

/// A book's chapter on the left, as CurrentChapterLabel draws a video's, and which one it is on the right, never cut.
/// The whole line opens the chapters. Twin: ChapterLine in RemoteSlots.kt.
private struct RemoteChapterLine: View {
	let viewModel: PlayerViewModel
	let chapter: AudioChapterLine
	let open: () -> Void

	var body: some View {
		Button(action: open) {
			HStack(spacing: PlayerConstants.audioChapterGap) {
				Text(chapter.title)
					.foregroundStyle(.white.opacity(0.7))
					.lineLimit(1)
				Spacer(minLength: 0)
				if let count = chapter.count {
					Text(count)
						.foregroundStyle(.white.opacity(0.6))
						.fixedSize()
				}
			}
			.font(.caption)
			.contentShape(Rectangle().inset(by: -PlayerConstants.audioChapterTouchOutset))
		}
		.buttonStyle(RemoteLineButtonStyle())
		.accessibilityLabel(viewModel.str("openChapters", "Chapters"))
		.accessibilityValue([chapter.title, chapter.count].compactMap { $0 }.joined(separator: ", "))
	}
}

/// The plain style, but for a disabled button: that one it greys by itself, and the bar's load does not show at once.
private struct RemoteLineButtonStyle: ButtonStyle {
	func makeBody(configuration: Configuration) -> some View {
		configuration.label.opacity(configuration.isPressed ? PlayerConstants.remoteInertOpacity : 1)
	}
}

/// Previous, back, play, forward, next, or the audio screen's own buttons: the chrome's transport at the remote sizes,
/// play a white disc.
struct RemoteTransportRow: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	let layout: RemoteLayout
	let spinner: Bool
	let showsPreviousNext: Bool
	let showsSeek: Bool

	var body: some View {
		PlayerCenterControls(
			viewModel: viewModel, time: viewModel.time, style: TransportStyle(RemoteTransport.of(layout)), showsSpinner: spinner,
			showsPreviousNext: showsPreviousNext, showsSeek: showsSeek, audio: screen.audio?.transport, sendAudio: screen.sendAudio
		)
	}
}

extension View {
	/// A control the TV's state leaves inactive: dimmed, deaf to touches, and dimmed to VoiceOver too. `dimmed`: drawn so;
	/// the audio screen's bar is deaf from the start of a load, greyed only once it has lasted.
	func remoteInert(_ inert: Bool, dimmed: Bool? = nil) -> some View {
		opacity(dimmed ?? inert ? PlayerConstants.remoteInertOpacity : 1)
			.disabled(inert)
	}
}

/// The bottom row: the TV on the left, episodes, audio and subtitles on the right, or the audio screen's buttons.
struct RemoteBottomRow: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	let targetName: String?
	let model: RemoteScreenModel

	var body: some View {
		HStack(spacing: 0) {
			RemoteTargetButton(viewModel: viewModel, targetName: targetName, connected: screen.playsOnTarget)
			Spacer(minLength: 0)
			RemoteEndButtons(viewModel: viewModel, screen: screen, model: model)
		}
	}
}

/// Couched and wide: the chevron on the left; the TV, the track buttons and "more" on the right, in one bar across the top.
/// The bar reaches past the side margins by the air its end buttons have, so their ink meets the margins.
struct RemoteTopBar: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	let targetName: String?
	let model: RemoteScreenModel

	var body: some View {
		let showsMore = model.showsMoreMenu && RemoteMoreButton.shows(viewModel, screen)
		let trackButtons = screen.audio?.bottom.count
			?? RemoteTrackButtons.shown(viewModel: viewModel, model: model).count + (model.controls.any ? 1 : 0)
		let ink = RemoteMetrics.topBarInkInsets(end: RemoteTopBarEnd.of(showsMore: showsMore, trackButtons: trackButtons))
		HStack(spacing: 0) {
			RemoteChevron(viewModel: viewModel)
			Spacer(minLength: 0)
			// A long TV name ends in an ellipsis; the buttons keep their boxes.
			RemoteTargetButton(viewModel: viewModel, targetName: targetName, connected: screen.playsOnTarget)
			RemoteEndButtons(viewModel: viewModel, screen: screen, model: model)
			if showsMore { RemoteMoreButton(viewModel: viewModel, screen: screen) }
		}
		// Negative padding lays the row out wider than its place, drawn past both margins by as much.
		.padding(.leading, -CGFloat(ink.start))
		.padding(.trailing, -CGFloat(ink.end))
	}
}

private struct RemoteChevron: View {
	@ObservedObject var viewModel: PlayerViewModel

	var body: some View {
		Button {
			viewModel.close()
		} label: {
			Image(systemName: "chevron.down")
				.font(.system(size: 22, weight: .semibold))
				.foregroundStyle(.white)
				.frame(width: remoteButton, height: remoteButton)
				.contentShape(Rectangle())
		}
		.accessibilityLabel(viewModel.str("close", "Close"))
	}
}

/// Two arrows apart: the panel's screen, full screen.
private struct RemoteFullScreenButton: View {
	let viewModel: PlayerViewModel
	let action: () -> Void

	var body: some View {
		Button(action: action) {
			Image(systemName: "arrow.up.left.and.arrow.down.right")
				.font(.system(size: 20, weight: .semibold))
				.foregroundStyle(.white)
				.frame(width: remoteButton, height: remoteButton)
				.contentShape(Rectangle())
		}
		.accessibilityLabel(viewModel.str("fullScreen", "Full screen"))
	}
}

/// Quality and chapters: what the remote capabilities leave of the local "more" menu; nothing when it has neither. On
/// the audio screen, JS's lines and the technical info.
private struct RemoteMoreButton: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState

	static func shows(_ viewModel: PlayerViewModel, _ screen: RemoteScreenState) -> Bool {
		RemoteMore.shows(
			chapters: viewModel.chapters.count, qualities: viewModel.qualityMenu.count, audio: screen.audio != nil
		)
	}

	var body: some View {
		if Self.shows(viewModel, screen) {
			MoreMenu(viewModel: viewModel, audio: screen.audio?.more, onAudioLine: screen.pickMenuLine) {
				Image(systemName: "ellipsis")
					.font(.system(size: 20, weight: .semibold))
					.foregroundStyle(.white)
					.frame(width: remoteButton, height: remoteButton)
					.contentShape(Rectangle())
			}
			.accessibilityLabel(viewModel.str("more", "More"))
		}
	}
}

/// The TV's name with the Cast icon, a Jellyfin device's with its own; opens the Cast sheet, which points at it. In the active color while a TV plays,
/// always the case of a TV's video; the audio session on this device has it white, with no dot.
private struct RemoteTargetButton: View {
	@ObservedObject var viewModel: PlayerViewModel
	let targetName: String?
	let connected: Bool
	@ScaledMetric(relativeTo: .footnote) private var nameSize: CGFloat = 14
	@State private var frame: CGRect = .zero
	@Environment(\.remoteAccent) private var accent

	var body: some View {
		Button {
			viewModel.openOutputSheet(anchor: frame)
		} label: {
			HStack(spacing: 8) {
				VStack(spacing: 3) {
					Group {
						if viewModel.targetIsPlayOn {
							Image(systemName: RemoteTarget.playOnSymbol)
								.font(.system(size: 17, weight: .semibold))
								.foregroundStyle(connected ? accent : .white)
						} else {
							CastGlyph(connected: connected)
								.fill(connected ? accent : .white)
						}
					}
					.frame(width: 20, height: 20)
					ActiveDot(active: connected)
				}
				.padding(.top, 7)
				if let targetName {
					Text(targetName)
						.font(.system(size: nameSize, weight: .semibold))
						.foregroundStyle(accent)
						.lineLimit(1)
				}
			}
			.padding(.horizontal, 8)
			// With no name, the icon alone is narrower than a target.
			.frame(minWidth: remoteButton, minHeight: remoteButton)
			.contentShape(Rectangle())
		}
		.background(
			GeometryReader { proxy in
				Color.clear
					.onAppear { frame = proxy.frame(in: .global) }
					.onChange(of: proxy.frame(in: .global)) { frame = $0 }
			}
		)
		.accessibilityLabel(targetName ?? viewModel.castButtonLabel)
		.accessibilityValue(viewModel.castButtonState)
	}
}

/// What ends the bottom row and the top bar: a video's track buttons, or the audio screen's.
private struct RemoteEndButtons: View {
	let viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	let model: RemoteScreenModel

	var body: some View {
		if let audio = screen.audio {
			ForEach(Array(audio.bottom.enumerated()), id: \.offset) { _, item in audioButton(item, audio) }
		} else {
			RemoteTrackButtons(viewModel: viewModel, model: model)
			if model.controls.any {
				Button {
					screen.showsControls = true
				} label: {
					ActiveIcon(systemName: "dpad", active: false)
				}
				.accessibilityLabel(viewModel.str("remotePad", "Remote control"))
				.remoteInert(!model.transportEnabled)
			}
		}
	}

	@ViewBuilder
	private func audioButton(_ item: AudioBottomItem, _ audio: AudioScreenContent) -> some View {
		switch item {
		case .speed(let label, let on):
			AudioLinesMenu(menu: audio.speed, onPick: screen.pickMenuLine) { RemoteSpeedLabel(label: label, on: on) }
				.accessibilityLabel("\(viewModel.str("speed", "Speed")), \(label)")
		case .sleepTimer(let on):
			AudioLinesMenu(menu: audio.sleepTimer, onPick: screen.pickMenuLine) {
				ActiveIcon(systemName: "moon.fill", active: on, showsDot: false)
			}
			.accessibilityLabel(viewModel.str("sleepTimer", "Sleep timer"))
			// Over the menu, not in its label: a label that changes each second would redraw the open menu. VoiceOver
			// reads it after the button.
			.overlay(alignment: .bottom) { RemoteTimerLabel(timer: screen.audioTimerLabel).allowsHitTesting(false) }
		case .queue:
			Button {
				screen.sendAudio(["type": "listOpen", "list": "queue"])
			} label: {
				ActiveIcon(systemName: "music.note.list", active: false)
			}
			.accessibilityLabel(viewModel.str("queue", "Queue"))
		case .bookPanel:
			Button {
				screen.sendAudio(["type": "listOpen", "list": "chapters"])
			} label: {
				ActiveIcon(systemName: "list.bullet", active: false)
			}
			.accessibilityLabel(viewModel.str("bookPanel", "Chapters, bookmarks and up next"))
		}
	}
}

/// The speed a book plays at, on one line in an icon's place, with an icon's dot: it grows with the text size, and the
/// TV's name gives way.
private struct RemoteSpeedLabel: View {
	let label: String
	let on: Bool
	@ScaledMetric(relativeTo: .subheadline) private var size = CGFloat(PlayerConstants.audioSpeedLabelSize)
	@Environment(\.remoteAccent) private var accent

	var body: some View {
		VStack(spacing: 3) {
			Text(label)
				.font(.system(size: size, weight: .semibold))
				.foregroundStyle(on ? accent : .white)
				.fixedSize()
				.frame(minHeight: 22)
			ActiveDot(active: on)
		}
		.padding(.top, 7)
		.frame(minWidth: remoteButton, minHeight: remoteButton)
		.contentShape(Rectangle())
	}
}

/// The time left under the moon, in the room of its dot: the only view that follows the timer, which ticks each second.
private struct RemoteTimerLabel: View {
	@ObservedObject var timer: AudioTimerLabel
	@ScaledMetric(relativeTo: .caption2) private var size = CGFloat(PlayerConstants.audioTimerLabelSize)
	@Environment(\.remoteAccent) private var accent

	var body: some View {
		if let text = timer.text {
			Text(text)
				.font(.system(size: fittedSize, weight: .semibold).monospacedDigit())
				.foregroundStyle(accent)
				.lineLimit(1)
				.minimumScaleFactor(0.5)
				.frame(width: remoteButton, height: PlayerConstants.audioTimerLabelHeight)
				.accessibilityLabel(timer.spoken ?? text)
		}
	}

	private var fittedSize: CGFloat {
		RemoteMetrics.timerLabelSize(scaled: size, lineHeight: UIFont.systemFont(ofSize: size, weight: .semibold).lineHeight)
	}
}

/// Episodes, audio and subtitles, each when it has something to offer and the player is not reduced; subtitles light
/// up while on. Audio and subtitles rest while nothing is loaded on the TV: a track change would have nothing to act on.
private struct RemoteTrackButtons: View {
	@ObservedObject var viewModel: PlayerViewModel
	let model: RemoteScreenModel

	private var tracksEnabled: Bool { model.trackMenusEnabled }

	/// Which buttons the screen shows: the body draws them, the couched top bar ends with the last.
	/// Twin: trackButtons in RemoteSlots.kt.
	struct Shown {
		let episodes: Bool
		let audio: Bool
		let subtitles: Bool
		var count: Int { [episodes, audio, subtitles].filter { $0 }.count }
	}

	static func shown(viewModel: PlayerViewModel, model: RemoteScreenModel) -> Shown {
		Shown(
			episodes: model.showsEpisodes && !viewModel.isSyncPlayActive && !viewModel.episodeList.isEmpty,
			audio: model.showsTrackMenus && model.showsAudio && !viewModel.audioMenu.isEmpty,
			subtitles: model.showsTrackMenus && model.showsSubtitles && !viewModel.subtitleMenu.isEmpty
		)
	}

	var body: some View {
		let shown = Self.shown(viewModel: viewModel, model: model)
		if shown.episodes {
			Button {
				viewModel.showEpisodeList = true
			} label: {
				ActiveIcon(systemName: "list.bullet", active: false)
			}
			.accessibilityLabel(viewModel.str("episodes", "Episodes"))
		}
		if shown.audio {
			AudioMenu(viewModel: viewModel) { ActiveIcon(systemName: "waveform", active: false) }
				.accessibilityLabel(viewModel.str("audio", "Audio"))
				.remoteInert(!tracksEnabled)
		}
		if shown.subtitles {
			let on = RemoteActive.subtitlesOn(selectedIndex: viewModel.subtitleMenu.first(where: { $0.selected })?.jellyfinIndex)
			SubtitleMenu(viewModel: viewModel) { ActiveIcon(systemName: "captions.bubble", active: on) }
				.accessibilityLabel(viewModel.str("subtitles", "Subtitles"))
				.remoteInert(!tracksEnabled)
		}
	}
}

/// An icon in the active color with a dot under it while active, white otherwise; the dot keeps its room.
struct ActiveIcon: View {
	let systemName: String
	let active: Bool
	var showsDot = true
	@Environment(\.remoteAccent) private var accent

	var body: some View {
		VStack(spacing: 3) {
			Image(systemName: systemName)
				.font(.system(size: 18, weight: .semibold))
				.foregroundStyle(active ? accent : .white)
				.frame(height: 22)
			ActiveDot(active: active && showsDot)
		}
		.padding(.top, 7)
		.frame(width: remoteButton, height: remoteButton)
		.contentShape(Rectangle())
	}
}

private struct ActiveDot: View {
	let active: Bool
	@Environment(\.remoteAccent) private var accent

	var body: some View {
		Circle()
			.fill(active ? accent : .clear)
			.frame(width: 4, height: 4)
	}
}
#endif
