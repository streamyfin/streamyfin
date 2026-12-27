#if os(iOS)
import SwiftUI

/// Center transport row: previous episode (episodes only), seek back,
/// previous/next chapter (chaptered items only), play/pause, seek forward,
/// next episode (episodes only).
///
/// The row has a fixed natural width (buttons + spacing), which in portrait
/// can exceed the screen — and an overflowing child inflates the root ZStack,
/// dragging the bars and edge sliders off screen with it. ViewThatFits steps
/// the density down until the row fits the available width.
struct PlayerCenterControls: View {
	@ObservedObject var viewModel: PlayerViewModel
	/// Not read directly, but hasPrevious/hasNextChapter derive from the
	/// playback clock — observing it keeps the chapter buttons' enabled
	/// state fresh as playback crosses chapter marks.
	@ObservedObject var time: PlaybackTimeModel

	/// The remote screen's fixed sizes and look; nil keeps the chrome's density tiers.
	var style: TransportStyle?
	/// The remote screen spins from the state of the TV (RemoteScreenModel); nil follows the engine's loading.
	var showsSpinner: Bool?
	/// The reduced remote player has no episodes: neither previous nor next, whatever the view model holds.
	var showsPreviousNext = true
	/// A Play On device that takes no seek has no seek buttons on the remote row.
	var showsSeek = true
	/// The audio screen's buttons, left to right, in place of the remote row's; nil for a video.
	var audio: [AudioTransportSlot]?
	/// Where the audio screen's own presses go (RemoteScreenState.sendAudio).
	var sendAudio: ([String: Any]) -> Void = { _ in }

	private var hasChapters: Bool { !viewModel.chapters.isEmpty }

	var body: some View {
		Group {
			if let style, let audio {
				audioRow(style, audio)
			} else if let style {
				discRow(style)
			} else {
				tiers
			}
		}
		// Media controls keep their left-to-right order in right-to-left languages, seek back on the left, as the
		// position bar's timeline and the remote artwork's double tap halves do.
		.environment(\.layoutDirection, .leftToRight)
	}

	private var tiers: some View {
		ViewThatFits(in: .horizontal) {
			row(.regular)
			row(.compact)
			row(.dense)
			// Last resort (narrow portrait with chapters): drop the episode
			// prev/next buttons — the JS player never has them in the center
			// row either, and the episode list / countdown / top bar keep
			// episode navigation reachable.
			row(.dense, includeEpisodeButtons: false)
		}
	}

	// MARK: - Density tiers

	private struct RowMetrics {
		let spacing: CGFloat
		let sideButton: CGFloat
		let playButton: CGFloat
		/// Seek forward/backward glyphs.
		let seekIconSize: CGFloat
		/// Episode/chapter jump glyphs.
		let jumpIconSize: CGFloat
		let playIconSize: CGFloat
	}

	private enum Density {
		case regular, compact, dense
	}

	private func metrics(for density: Density) -> RowMetrics {
		switch density {
		case .regular:
			return RowMetrics(
				spacing: hasChapters ? 24 : 36,
				sideButton: 56, playButton: 80,
				seekIconSize: 30, jumpIconSize: 22, playIconSize: 48
			)
		case .compact:
			return RowMetrics(
				spacing: hasChapters ? 14 : 24,
				sideButton: 48, playButton: 68,
				seekIconSize: 26, jumpIconSize: 19, playIconSize: 40
			)
		case .dense:
			return RowMetrics(
				spacing: 10,
				sideButton: 40, playButton: 56,
				seekIconSize: 22, jumpIconSize: 17, playIconSize: 34
			)
		}
	}

	// MARK: - Row

	private func row(_ density: Density, includeEpisodeButtons: Bool = true) -> some View {
		let m = metrics(for: density)
		let showEpisodeButtons = includeEpisodeButtons && (viewModel.isSyncPlayActive || viewModel.metadata?.isEpisode == true)
		return HStack(spacing: m.spacing) {
			if showEpisodeButtons {
				controlButton(systemName: "backward.end.fill", iconSize: m.jumpIconSize, frame: m.sideButton) {
					viewModel.playPreviousEpisode()
				}
				.accessibilityLabel(previousLabel)
				.disabled(viewModel.isSyncPlayActive && viewModel.syncPlay?.hasPrevious != true)
			}

			// A live stream has nowhere to skip to.
			if !viewModel.isLive {
				seekButton(prefix: "gobackward", seconds: viewModel.seekBackwardSec, iconSize: m.seekIconSize, frame: m.sideButton) {
					viewModel.seekBackward()
				}
			}

			if hasChapters {
				controlButton(systemName: "backward.fill", iconSize: m.jumpIconSize, frame: m.sideButton) {
					viewModel.goToPreviousChapter()
				}
				.opacity(viewModel.hasPreviousChapter ? 1 : 0.3)
				.disabled(!viewModel.hasPreviousChapter)
			}

			Button {
				viewModel.togglePlayPause()
			} label: {
				Image(systemName: viewModel.isPlaying ? "pause.fill" : "play.fill")
					.font(.system(size: m.playIconSize, weight: .bold))
					.foregroundStyle(.white)
					// On the icon: at opacity 0 the button would take no tap, and a loading video could not be paused.
					.opacity(viewModel.isBuffering ? 0 : 1)
					.frame(width: m.playButton, height: m.playButton)
					.contentShape(Rectangle())
			}
			.accessibilityLabel(viewModel.isPlaying ? viewModel.str("pause", "Pause") : viewModel.str("play", "Play"))

			if hasChapters {
				controlButton(systemName: "forward.fill", iconSize: m.jumpIconSize, frame: m.sideButton) {
					viewModel.goToNextChapter()
				}
				.opacity(viewModel.hasNextChapter ? 1 : 0.3)
				.disabled(!viewModel.hasNextChapter)
			}

			if !viewModel.isLive {
				seekButton(prefix: "goforward", seconds: viewModel.seekForwardSec, iconSize: m.seekIconSize, frame: m.sideButton) {
					viewModel.seekForward()
				}
			}

			if showEpisodeButtons {
				controlButton(systemName: "forward.end.fill", iconSize: m.jumpIconSize, frame: m.sideButton) {
					viewModel.playNextEpisode()
				}
				.accessibilityLabel(nextLabel)
				.opacity((viewModel.isSyncPlayActive ? viewModel.syncPlay?.hasNext == true : viewModel.nextEpisode != nil) ? 1 : 0.35)
				.disabled(viewModel.isSyncPlayActive ? viewModel.syncPlay?.hasNext != true : viewModel.nextEpisode == nil)
			}
		}
	}

	// MARK: - Remote row

	/// Previous, back, play, forward, next at fixed sizes: play a white disc with a dark icon and its loading ring
	/// inside, no chapter buttons (the "more" menu has the chapters).
	private func discRow(_ s: TransportStyle) -> some View {
		// From the episode list, not nextEpisode: on a remote screen that is what comes after the list sent. Previous
		// restarts the episode or asks JS for the one before, so it stands on the first episode of a list too.
		let neighbours = viewModel.remoteNeighbours
		return FittingGapStack(gap: s.gap) {
			if showsPreviousNext && (neighbours.hasPrevious || neighbours.hasNext) {
				controlButton(systemName: "backward.end.fill", iconSize: 22, frame: s.side) {
					viewModel.remotePrevious()
				}
				.accessibilityLabel(previousLabel)
			}

			if showsSeek {
				seekButton(prefix: "gobackward", seconds: viewModel.seekBackwardSec, iconSize: 28, frame: s.seek) {
					viewModel.seekBackward()
				}
			}

			playDisc(s)

			if showsSeek {
				seekButton(prefix: "goforward", seconds: viewModel.seekForwardSec, iconSize: 28, frame: s.seek) {
					viewModel.seekForward()
				}
			}

			if showsPreviousNext && (neighbours.hasPrevious || neighbours.hasNext) {
				controlButton(systemName: "forward.end.fill", iconSize: 22, frame: s.side) {
					viewModel.remoteNext()
				}
				.accessibilityLabel(nextLabel)
				.opacity(neighbours.hasNext ? 1 : 0.35)
				.disabled(!neighbours.hasNext)
			}
		}
	}

	/// Play and pause, a white disc with a dark icon and its loading ring inside.
	private func playDisc(_ s: TransportStyle) -> some View {
		Button {
			viewModel.togglePlayPause()
		} label: {
			ZStack {
				Circle().fill(.white)
				if showsSpinner ?? viewModel.isBuffering {
					ProgressView().tint(.black)
				} else {
					Image(systemName: viewModel.isPlaying ? "pause.fill" : "play.fill")
						.font(.system(size: s.play * 0.42, weight: .bold))
						.foregroundStyle(.black)
				}
			}
			.frame(width: s.play, height: s.play)
			.contentShape(Circle())
		}
		// Named for VoiceOver: while the TV buffers, the loading ring leaves no image to take a name from.
		.accessibilityLabel(viewModel.isPlaying ? viewModel.str("pause", "Pause") : viewModel.str("play", "Play"))
	}

	// MARK: - Audio row

	/// Shuffle, previous, play, next, repeat, those the output has: previous and next at the size a video's seeks have.
	/// A book has the seeks themselves, and its previous and next, from chapter to chapter, at a video's size.
	private func audioRow(_ s: TransportStyle, _ slots: [AudioTransportSlot]) -> some View {
		let byChapter = slots.contains(.seekBack)
		return FittingGapStack(gap: s.gap) {
			ForEach(Array(slots.enumerated()), id: \.offset) { _, slot in audioButton(slot, s, byChapter: byChapter) }
		}
	}

	@ViewBuilder
	private func audioButton(_ slot: AudioTransportSlot, _ s: TransportStyle, byChapter: Bool) -> some View {
		let neighbour = byChapter ? (icon: CGFloat(22), frame: s.side) : (icon: CGFloat(28), frame: s.seek)
		switch slot {
		case .shuffle(let on, let enabled):
			Button { sendAudio(["type": "shuffle"]) } label: { ActiveIcon(systemName: "shuffle", active: on) }
				.accessibilityLabel(viewModel.str("shuffle", "Shuffle"))
				.accessibilityAddTraits(on ? .isSelected : [])
				.remoteInert(!enabled)
		case .previous(let enabled):
			controlButton(systemName: "backward.end.fill", iconSize: neighbour.icon, frame: neighbour.frame) {
				viewModel.haptic()
				viewModel.engine?.skipToPrevious()
			}
			.accessibilityLabel(
				byChapter ? viewModel.str("previousChapter", "Previous chapter") : viewModel.str("previousTrack", "Previous track")
			)
			.remoteInert(!enabled)
		// JS moves in the book: the view model's own seek would stop at the chapter's edges.
		case .seekBack:
			seekButton(prefix: "gobackward", seconds: viewModel.seekBackwardSec, iconSize: 28, frame: s.seek) {
				sendAudio(["type": "skip", "direction": "back"])
			}
			.accessibilityLabel(viewModel.str("skipBack", "Skip back"))
			// The name has the seconds in it: the glyph's own number would say them twice.
			.accessibilityValue("")
		case .play:
			playDisc(s)
		case .seekForward:
			seekButton(prefix: "goforward", seconds: viewModel.seekForwardSec, iconSize: 28, frame: s.seek) {
				sendAudio(["type": "skip", "direction": "forward"])
			}
			.accessibilityLabel(viewModel.str("skipForward", "Skip forward"))
			.accessibilityValue("")
		case .next(let enabled):
			controlButton(systemName: "forward.end.fill", iconSize: neighbour.icon, frame: neighbour.frame) {
				viewModel.haptic()
				viewModel.engine?.skipToNext()
			}
			.accessibilityLabel(
				byChapter ? viewModel.str("nextChapter", "Next chapter") : viewModel.str("nextTrack", "Next track")
			)
			.remoteInert(!enabled)
		case .repeatMode(let mode):
			Button { sendAudio(["type": "repeat"]) } label: {
				ActiveIcon(systemName: mode == .one ? "repeat.1" : "repeat", active: mode != .off)
			}
			.accessibilityLabel(repeatLabel(mode))
		}
	}

	private func repeatLabel(_ mode: AudioRepeat) -> String {
		switch mode {
		case .off: return viewModel.str("repeatOff", "Repeat off")
		case .all: return viewModel.str("repeatAll", "Repeat all")
		case .one: return viewModel.str("repeatOne", "Repeat one")
		}
	}

	private func seekButton(
		prefix: String,
		seconds: Double,
		iconSize: CGFloat,
		frame: CGFloat,
		action: @escaping () -> Void
	) -> some View {
		Button(action: action) {
			SeekGlyph(prefix: prefix, seconds: seconds, size: iconSize)
				.foregroundStyle(.white)
				.frame(width: frame, height: frame)
				.contentShape(Rectangle())
		}
	}

	// Without a label VoiceOver reads the symbols' names, "Go To End" and "Go To Start", not what the buttons do.
	private var previousLabel: String { viewModel.str("previousEpisode", "Previous episode") }
	private var nextLabel: String { viewModel.str("nextEpisode", "Next episode") }

	private func controlButton(
		systemName: String,
		iconSize: CGFloat,
		frame: CGFloat,
		action: @escaping () -> Void
	) -> some View {
		Button(action: action) {
			Image(systemName: systemName)
				.font(.system(size: iconSize, weight: .semibold))
				.foregroundStyle(.white)
				.frame(width: frame, height: frame)
				.contentShape(Rectangle())
		}
	}
}

/// The remote transport's row: its buttons at their own sizes, `gap` apart, or closer when the width offered is
/// narrower than the buttons and their gaps (RemoteTransport.fittingGap). An HStack at a fixed spacing spilled past
/// a narrow column instead.
struct FittingGapStack: Layout {
	let gap: CGFloat

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
		let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
		let buttons = sizes.reduce(0) { $0 + $1.width }
		let natural = buttons + gap * CGFloat(max(sizes.count - 1, 0))
		// Never narrower than the buttons alone: a gap may give way, a button may not.
		let width = proposal.width.map { max(min($0, natural), buttons) } ?? natural
		return CGSize(width: width, height: sizes.map(\.height).max() ?? 0)
	}

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
		let buttons = sizes.reduce(0) { $0 + $1.width }
		let fitted = CGFloat(RemoteTransport.fittingGap(
			width: Double(bounds.width), buttons: Double(buttons), count: sizes.count, gap: Double(gap)
		))
		var x = bounds.minX + max((bounds.width - buttons - fitted * CGFloat(max(sizes.count - 1, 0))) / 2, 0)
		for (subview, size) in zip(subviews, sizes) {
			subview.place(at: CGPoint(x: x, y: bounds.midY), anchor: .leading, proposal: ProposedViewSize(size))
			x += size.width + fitted
		}
	}
}

/// The transport's sizes when a screen fixes them (the remote one), in points.
struct TransportStyle: Equatable {
	let side: CGFloat
	let seek: CGFloat
	let play: CGFloat
	let gap: CGFloat

	init(_ t: RemoteTransport) {
		side = CGFloat(t.side)
		seek = CGFloat(t.seek)
		play = CGFloat(t.play)
		gap = CGFloat(t.gap)
	}
}
#endif
