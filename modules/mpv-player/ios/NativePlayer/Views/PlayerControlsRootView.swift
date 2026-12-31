#if os(iOS)
import Combine
import SwiftUI
import UIKit

/// Root overlay for the presented native player. Flat dark look modeled on
/// the iOS system player: white SF Symbols, gradient scrims, monospaced-digit
/// time labels. Subtitles are burned into the video frames by mpv
/// (avfoundation-composite-osd), so this overlay never has to dodge them.
struct PlayerControlsRootView: View {
	@ObservedObject var viewModel: PlayerViewModel

	private enum DragAxis { case horizontal, vertical }

	// One gesture session on the background surface: the axis locks on the
	// first movement and sticks for the whole drag (mirror of the JS
	// useGestureDetection).
	@State private var dragAxis: DragAxis?
	@State private var dragOnLeftHalf = false
	@State private var dragStartFraction: Double = 0
	@State private var dragStartLevel: Double = 0
	@State private var bottomBarHeight: CGFloat = 0
	/// A pinch or an engaged 2× hold took over this touch sequence — the drag
	/// must stay dead until the fingers lift, or its accumulated translation
	/// (finger spread / hold drift) would scrub or yank the sliders against a
	/// stale baseline.
	@State private var dragSuppressed = false

	/// Points of vertical travel for a full 0→1 volume/brightness swing.
	private let verticalDragRange: CGFloat = 280

	var body: some View {
		GeometryReader { geometry in
			// Portrait phones can't fit the full top-bar button row — late
			// data pushes (episode list) add buttons after load, so the bar
			// must adapt by width, not by content.
			content(size: geometry.size, bottomSafeAreaInset: geometry.safeAreaInsets.bottom)
		}
	}

	private func content(size: CGSize, bottomSafeAreaInset: CGFloat) -> some View {
		ZStack {
			// Tap-to-toggle catcher behind everything interactive; also the
			// gesture surface — controls layered above receive their own
			// touches first, so drags here only start on empty video area.
			tapSurface(size: size)
				.gesture(surfaceDragGesture(size: size))
				.gesture(holdSpeedGesture)

			if viewModel.externalDisplay == .display {
				ExternalDisplayIndicator(
					text: viewModel.str("playingOnExternalDisplay", "Playing on the external display")
				)
				.transition(.opacity)
			}

			if viewModel.controlsVisible {
				scrims
				// zIndex lifts the bars above the center-controls layer below:
				// the trickplay bubble pops up out of the bottom bar's scrubber
				// and must cover the play/skip buttons in landscape, not duck
				// under them. Hit-testing is unaffected — the layer's empty
				// middle isn't tappable.
				topChrome(
					compact: size.width < 500,
					isUpright: size.height > size.width,
					// The fold makes room for the Cast button: without it the row fits.
					foldsPictureInPicture: size.width < PlayerTopBar.pictureInPictureFoldWidth
						&& viewModel.capabilities.cast && !viewModel.isSyncPlayActive
				)
					.transition(.opacity)
					.zIndex(1)
			}

			if viewModel.showSubtitleScaleControl {
				SubtitleScaleOverlay(
					viewModel: viewModel,
					onClose: closeSubtitleScaleControl
				)
				.frame(maxWidth: 360)
				.frame(
					maxHeight: .infinity,
					alignment: viewModel.subtitlesAtTop ? .bottom : .top
				)
				.padding(.vertical, 64)
				.padding(.horizontal, 24)
				.transition(.scale(scale: 0.95).combined(with: .opacity))
				.zIndex(2)
			}

			if viewModel.isBuffering && !viewModel.isScrubbing && viewModel.errorMessage == nil {
				ProgressView()
					.controlSize(.large)
					.tint(.white)
			}

			adaptivePlaybackChrome(bottomSafeAreaInset: bottomSafeAreaInset)

			if viewModel.controlsVisible {
				fullWidthBottomChrome
					.transition(.opacity)
					.zIndex(1)
			}

			// Hold-to-speed feedback pill; lives outside controlsVisible so it
			// shows over clean video too.
			if viewModel.isHoldSpeedActive {
				VStack {
					HStack(spacing: 5) {
						Text(viewModel.holdSpeedLabel)
							.font(.footnote.weight(.bold).monospacedDigit())
						Image(systemName: "forward.fill")
							.font(.system(size: 11, weight: .semibold))
					}
					.foregroundStyle(.white)
					.padding(.horizontal, 14)
					.padding(.vertical, 8)
					.background(.black.opacity(0.55), in: Capsule())
					Spacer()
				}
				.padding(.top, 24)
				.transition(.opacity)
				.allowsHitTesting(false)
			}

			// Double-tap seek feedback: the numbered seek glyph flashes on the
			// tapped half; lives outside controlsVisible so it shows over
			// clean video too. id(forward) swaps sides via a crossfade instead
			// of sliding the pill across the screen.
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
				.padding(.horizontal, 48)
				.transition(.opacity)
				.allowsHitTesting(false)
			}

			// Lock mode: taps only toggle this transient unlock pill.
			if viewModel.controlsLocked && viewModel.unlockButtonRevealed {
				VStack {
					Button {
						viewModel.unlockControls()
					} label: {
						HStack(spacing: 6) {
							Image(systemName: "lock.open.fill")
								.font(.system(size: 13, weight: .semibold))
							Text(viewModel.str("unlock", "Unlock"))
								.font(.footnote.weight(.semibold))
						}
						.foregroundStyle(.white)
						.padding(.horizontal, 14)
						.padding(.vertical, 9)
						.background(.black.opacity(0.55), in: Capsule())
					}
					Spacer()
				}
				.padding(.top, 24)
				.transition(.opacity)
			}

			TechnicalInfoLayer(viewModel: viewModel)

			if viewModel.showStillWatching {
				// Above the bars layer (zIndex 1); shown even in lock mode —
				// the video has ended and this is the only way forward.
				StillWatchingOverlay(viewModel: viewModel)
					.transition(.opacity)
					.zIndex(2)
			}

			if let message = viewModel.errorMessage {
				errorOverlay(message: message)
					.zIndex(3)
			}
		}
		// Any touch-down anywhere on the overlay (buttons included — the
		// gesture is simultaneous, so it never steals their taps) re-arms the
		// auto-hide so the chrome can't vanish mid-press.
		.simultaneousGesture(
			DragGesture(minimumDistance: 0)
				.onChanged { _ in viewModel.touchInteractionOccurred() }
		)
		.animation(.easeInOut(duration: 0.2), value: viewModel.showStillWatching)
		.animation(.easeInOut(duration: 0.2), value: viewModel.activeSegment?.startSec)
		.animation(.easeInOut(duration: 0.2), value: viewModel.countdownRemaining != nil)
		.animation(.easeInOut(duration: 0.2), value: viewModel.volumeSliderRevealed)
		.animation(.easeInOut(duration: 0.2), value: viewModel.brightnessSliderRevealed)
		.animation(.easeInOut(duration: 0.2), value: viewModel.unlockButtonRevealed)
		.animation(.easeInOut(duration: 0.15), value: viewModel.isHoldSpeedActive)
		.animation(.easeInOut(duration: 0.15), value: viewModel.showSubtitleScaleControl)
		.animation(.easeInOut(duration: 0.15), value: viewModel.doubleTapSeekForward)
		.onPreferenceChange(BottomBarHeightPreferenceKey.self) { height in
			bottomBarHeight = height
		}
		.overlayPreferenceValue(PlayerChromeAnchorPreferenceKey.self) { anchors in
			GeometryReader { geometry in
				if viewModel.controlsVisible,
					let scrubberAnchor = anchors.scrubber {
					let scrubberFrame = geometry[scrubberAnchor]
					let chapterMinY = anchors.brightness.map { geometry[$0].maxY }
						?? scrubberFrame.minY
					let chapterHeight = max(scrubberFrame.midY - chapterMinY, 0)
					let chapterMaxX = anchors.chapterObstructions
						.map { geometry[$0].minX }
						.min() ?? scrubberFrame.maxX
					let chapterWidth = max(chapterMaxX - scrubberFrame.minX, 0)
					if chapterWidth > 0, chapterHeight > 0 {
						CurrentChapterLabel(viewModel: viewModel, time: viewModel.time)
							.frame(
								width: chapterWidth,
								height: chapterHeight,
								alignment: .leading
							)
							.clipped()
							.position(
								x: scrubberFrame.minX + chapterWidth / 2,
								y: chapterMinY + chapterHeight / 2
							)
							.allowsHitTesting(false)
					}
				}
			}
		}
		.animation(.easeInOut(duration: 0.2), value: viewModel.controlsVisible)
		// SwiftUI never delivers onEnded when the SYSTEM cancels the touch
		// (incoming call, Control Center edge swipe, backgrounding) — release
		// an engaged hold here or playback stays stuck at 2×.
		.onReceive(
			NotificationCenter.default.publisher(
				for: UIApplication.willResignActiveNotification
			)
		) { _ in
			viewModel.endHoldSpeed()
			// A drag the system cancels never reaches onEnded either: undo
			// what it started, or the next drag keeps its axis (and could
			// seek although that swipe is off) or stays ignored.
			if dragAxis == .horizontal { viewModel.cancelScrub() }
			if dragAxis == .vertical {
				if dragOnLeftHalf {
					viewModel.brightnessController.isUserInteracting = false
				} else {
					viewModel.volumeController.isUserInteracting = false
				}
			}
			dragAxis = nil
			dragSuppressed = false
		}
		.sheet(isPresented: $viewModel.showEpisodeList) {
			EpisodeListView(viewModel: viewModel)
		}
		.sheet(isPresented: $viewModel.showSyncPlayQueue) {
			SyncPlayQueueView(viewModel: viewModel)
		}
		.sheet(isPresented: $viewModel.showSubtitleSearch) {
			SubtitleSearchView(viewModel: viewModel)
		}
	}

	// MARK: - Surface gestures

	/// The tap catcher. With double-tap-to-seek on, the double tap is
	/// composed exclusively before the single tap, so the toggle waits out
	/// the double-tap window; when off (the default, and in lock mode where
	/// taps must keep revealing the unlock pill instantly, and on a live
	/// stream, which has nowhere to seek) no double tap is attached at all and
	/// the toggle stays immediate.
	@ViewBuilder
	private func tapSurface(size: CGSize) -> some View {
		let surface = Color.clear.contentShape(Rectangle())
		if viewModel.doubleTapToSeekEnabled && !viewModel.controlsLocked
			&& !viewModel.showSubtitleScaleControl && !viewModel.isLive {
			surface.gesture(
				SpatialTapGesture(count: 2)
					.onEnded { value in
						viewModel.doubleTapSeek(forward: value.location.x >= size.width / 2)
					}
					.exclusively(
						before: TapGesture().onEnded { handleSurfaceTap() }
					)
			)
		} else {
			surface.onTapGesture { handleSurfaceTap() }
		}
	}

	private func handleSurfaceTap() {
		viewModel.toggleControls()
	}

	/// Press-and-hold anywhere on empty video = 2× until release. The long
	/// press alone ends the moment its duration elapses, so it sequences into
	/// a zero-distance drag that keeps the composite alive until the finger
	/// lifts — onEnded is the release. beginHoldSpeed re-entry-guards itself,
	/// so the repeated onChanged ticks during the drag phase are harmless.
	private var holdSpeedGesture: some Gesture {
		LongPressGesture(minimumDuration: 0.5)
			.sequenced(before: DragGesture(minimumDistance: 0))
			.onChanged { value in
				if case .second = value {
					viewModel.beginHoldSpeed()
				}
			}
			.onEnded { _ in
				viewModel.endHoldSpeed()
			}
	}

	/// Horizontal drag anywhere = scrub (Apple TV app style, through the same
	/// beginScrub/updateScrub/endScrub path as the scrubber, so trickplay,
	/// chapter haptics and pause-while-scrubbing come along). Vertical drag =
	/// brightness on the left half, volume on the right (JS GestureOverlay
	/// parity), with the edge pills transiently revealed as feedback.
	private func surfaceDragGesture(size: CGSize) -> some Gesture {
		DragGesture(minimumDistance: 12)
			.onChanged { value in
				guard !viewModel.controlsLocked,
					!viewModel.showStillWatching,
					viewModel.errorMessage == nil
				else { return }

				// iOS briefly delivers an edge swipe (Notification Centre,
				// Control Centre, the home indicator) before taking ownership.
				// Ignore the sequence before it changes player state.
				if surfaceDragStartsAtScreenEdge(
					startY: value.startLocation.y, surfaceHeight: size.height
				) {
					return
				}

				// A two-finger pinch or an engaged 2× hold owns this touch
				// sequence. Abandon any in-flight drag and ignore the rest;
				// resuming would apply accumulated movement to a stale baseline.
				if viewModel.isPinching || viewModel.isHoldSpeedActive || dragSuppressed {
					if !dragSuppressed {
						dragSuppressed = true
						if dragAxis == .vertical {
							if dragOnLeftHalf {
								viewModel.brightnessController.isUserInteracting = false
							} else {
								viewModel.volumeController.isUserInteracting = false
							}
						}
						dragAxis = nil
					}
					return
				}

				if dragAxis == nil {
					let horizontal = abs(value.translation.width) >= abs(value.translation.height)
					let onLeftHalf = value.startLocation.x < size.width / 2
					let allowed = horizontal
						? viewModel.horizontalSwipeSeekEnabled
						: (onLeftHalf ? viewModel.brightnessSwipeEnabled : viewModel.volumeSwipeEnabled)
					// A drag whose gesture is switched off does nothing until the
					// finger lifts, rather than switching axis or side mid-drag.
					if !allowed {
						dragSuppressed = true
						return
					}
					if horizontal {
						dragAxis = .horizontal
						if viewModel.duration > 0 {
							viewModel.showControls()
							viewModel.beginScrub()
							dragStartFraction = viewModel.scrubPosition / viewModel.duration
						}
					} else {
						dragAxis = .vertical
						dragOnLeftHalf = onLeftHalf
						if dragOnLeftHalf {
							// First: starting the interaction reads the screen's brightness. An engine with no
							// screen here leaves no brightness to drive.
							viewModel.brightnessController.isUserInteracting = viewModel.capabilities.brightness
							dragStartLevel = viewModel.brightnessController.brightness
						} else {
							dragStartLevel = viewModel.volumeController.volume
							viewModel.volumeController.isUserInteracting = true
						}
					}
				}

				switch dragAxis {
				case .horizontal:
					guard viewModel.isScrubbing, size.width > 0 else { return }
					viewModel.updateScrub(
						fraction: dragStartFraction + value.translation.width / size.width
					)
				case .vertical:
					let level = dragStartLevel - value.translation.height / verticalDragRange
					if dragOnLeftHalf {
						if viewModel.capabilities.brightness {
							viewModel.brightnessController.setBrightness(level)
							viewModel.revealBrightnessSliderTransiently()
						}
					} else {
						viewModel.volumeController.setVolume(level)
						viewModel.revealVolumeSliderTransiently()
					}
				case nil:
					break
				}
			}
			.onEnded { _ in
				dragSuppressed = false
				if dragAxis == .horizontal, viewModel.isScrubbing {
					viewModel.endScrub()
				}
				if dragAxis == .vertical {
					if dragOnLeftHalf {
						viewModel.brightnessController.isUserInteracting = false
					} else {
						viewModel.volumeController.isUserInteracting = false
					}
				}
				dragAxis = nil
			}
	}

	private var scrims: some View {
		VStack(spacing: 0) {
			LinearGradient(
				colors: [Color.black.opacity(0.6), Color.black.opacity(0)],
				startPoint: .top, endPoint: .bottom
			)
			.frame(height: 140)
			Spacer()
			LinearGradient(
				colors: [Color.black.opacity(0), Color.black.opacity(0.6)],
				startPoint: .top, endPoint: .bottom
			)
			.frame(height: 160)
		}
		.ignoresSafeArea()
		.allowsHitTesting(false)
	}

	private func closeSubtitleScaleControl() {
		viewModel.showSubtitleScaleControl = false
		viewModel.scheduleAutoHide()
	}

	private func topChrome(compact: Bool, isUpright: Bool, foldsPictureInPicture: Bool) -> some View {
		VStack(spacing: 0) {
			PlayerTopBar(viewModel: viewModel, compact: compact, foldsPictureInPicture: foldsPictureInPicture)
			// The subtitle size panel and the technical info take the same corner.
			if !viewModel.isScrubbing, !viewModel.showSubtitleScaleControl, !viewModel.showTechnicalInfo {
				OnScreenPeopleStrip(model: viewModel.onScreenPeople, imageHeaders: viewModel.imageHeaders)
					.padding(.top, 8)
					// On its side the sliders come up beside a second row.
					.padding(.horizontal, isUpright ? 0 : 26)
					.transition(.opacity)
			}
			Spacer()
		}
		.padding(.horizontal, 24)
		.padding(.vertical, 8)
	}

	private var brightnessSliderVisible: Bool {
		viewModel.showBrightnessSlider && viewModel.capabilities.brightness
			&& (viewModel.controlsVisible || viewModel.brightnessSliderRevealed)
	}

	private var volumeSliderVisible: Bool {
		viewModel.showVolumeSlider
			&& (viewModel.controlsVisible || viewModel.volumeSliderRevealed)
	}

	private func adaptivePlaybackChrome(bottomSafeAreaInset: CGFloat) -> some View {
		HStack {
			if brightnessSliderVisible {
				BrightnessSliderView(
					viewModel: viewModel,
					controller: viewModel.brightnessController
				)
				.anchorPreference(
					key: PlayerChromeAnchorPreferenceKey.self,
					value: .bounds
				) { anchor in
					PlayerChromeAnchors(brightness: anchor)
				}
				.transition(.opacity)
			} else if viewModel.controlsVisible && volumeSliderVisible {
				VolumeSliderView(
					viewModel: viewModel,
					controller: viewModel.volumeController
				)
				.hidden()
				.allowsHitTesting(false)
				.accessibilityHidden(true)
			}

			ZStack {
				if viewModel.controlsVisible {
					PlayerCenterControls(viewModel: viewModel, time: viewModel.time)
						.transition(.opacity)
				}
				bottomChrome(bottomSafeAreaInset: bottomSafeAreaInset)
					.zIndex(1)
			}
			.frame(maxWidth: .infinity, maxHeight: .infinity)

			if volumeSliderVisible {
				VolumeSliderView(
					viewModel: viewModel,
					controller: viewModel.volumeController
				)
				.transition(.opacity)
			} else if viewModel.controlsVisible && brightnessSliderVisible {
				BrightnessSliderView(
					viewModel: viewModel,
					controller: viewModel.brightnessController
				)
				.hidden()
				.allowsHitTesting(false)
				.accessibilityHidden(true)
			}
		}
		.padding(.horizontal)
	}

	private func bottomChrome(bottomSafeAreaInset: CGFloat) -> some View {
		let hiddenControlsBottomPadding: CGFloat? =
			bottomSafeAreaInset > 0 ? bottomSafeAreaInset : nil

		return VStack {
			Spacer()
			HStack(alignment: .bottom) {
				if let notice = viewModel.skippedSegmentNotice {
					Text(notice)
						.font(.subheadline.weight(.medium))
						.foregroundStyle(.white)
						.padding(.horizontal, 16)
						.padding(.vertical, 10)
						.background(.ultraThinMaterial, in: Capsule())
						.overlay(Capsule().stroke(.white.opacity(0.2), lineWidth: 1))
						.anchorPreference(
							key: PlayerChromeAnchorPreferenceKey.self,
							value: .bounds
						) { anchor in
							PlayerChromeAnchors(chapterObstructions: [anchor])
						}
						.transition(.opacity)
				}
				Spacer()
				if !viewModel.controlsLocked {
					if let countdown = viewModel.countdownRemaining, let next = viewModel.nextEpisode {
						NextEpisodeCountdownView(
							viewModel: viewModel, next: next, remaining: countdown
						)
						.anchorPreference(
							key: PlayerChromeAnchorPreferenceKey.self,
							value: .bounds
						) { anchor in
							PlayerChromeAnchors(chapterObstructions: [anchor])
						}
					} else if let segment = viewModel.activeSegment, segment.skipMode != "auto" {
						SkipSegmentButton(viewModel: viewModel, segment: segment)
							.anchorPreference(
								key: PlayerChromeAnchorPreferenceKey.self,
								value: .bounds
							) { anchor in
								PlayerChromeAnchors(chapterObstructions: [anchor])
							}
					}
				}
			}
		}
		.padding(
			.bottom,
			viewModel.controlsVisible ? bottomBarHeight : hiddenControlsBottomPadding
		)
	}

	private var fullWidthBottomChrome: some View {
		VStack {
			Spacer()
			PlayerBottomBar(viewModel: viewModel, time: viewModel.time)
				.background {
					GeometryReader { geometry in
						Color.clear.preference(
							key: BottomBarHeightPreferenceKey.self,
							value: geometry.size.height
						)
					}
				}
		}
		.padding(.horizontal)
	}

	private func errorOverlay(message: String) -> some View {
		VStack(spacing: 16) {
			Image(systemName: "exclamationmark.triangle.fill")
				.font(.system(size: 40))
				.foregroundStyle(.yellow)
			Text(viewModel.str("playbackError", "Playback error"))
				.font(.headline)
				.foregroundStyle(.white)
			Text(message)
				.font(.footnote)
				.foregroundStyle(.white.opacity(0.8))
				.multilineTextAlignment(.center)
				.lineLimit(4)
			Button {
				viewModel.dismissError()
			} label: {
				Text(viewModel.str("close", "Close"))
					.font(.headline)
					.padding(.horizontal, 28)
					.padding(.vertical, 10)
					.background(.white.opacity(0.2), in: Capsule())
					.foregroundStyle(.white)
			}
		}
		.padding(32)
		.frame(maxWidth: 420)
		.background(.black.opacity(0.85), in: RoundedRectangle(cornerRadius: 20))
	}
}

private struct BottomBarHeightPreferenceKey: PreferenceKey {
	static var defaultValue: CGFloat = 0

	static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
		value = max(value, nextValue())
	}
}

private struct PlayerChromeAnchors {
	var brightness: Anchor<CGRect>?
	var scrubber: Anchor<CGRect>?
	var chapterObstructions: [Anchor<CGRect>]

	init(
		brightness: Anchor<CGRect>? = nil,
		scrubber: Anchor<CGRect>? = nil,
		chapterObstructions: [Anchor<CGRect>] = []
	) {
		self.brightness = brightness
		self.scrubber = scrubber
		self.chapterObstructions = chapterObstructions
	}
}

private struct PlayerChromeAnchorPreferenceKey: PreferenceKey {
	static var defaultValue = PlayerChromeAnchors()

	static func reduce(value: inout PlayerChromeAnchors, nextValue: () -> PlayerChromeAnchors) {
		let next = nextValue()
		value.brightness = next.brightness ?? value.brightness
		value.scrubber = next.scrubber ?? value.scrubber
		value.chapterObstructions.append(contentsOf: next.chapterObstructions)
	}
}

/// The current chapter's name, drawn above the bar (the remote screen's too).
struct CurrentChapterLabel: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var time: PlaybackTimeModel

	var body: some View {
		if let chapterName = viewModel.chapterName(at: time.displayPosition) {
			Text(chapterName)
				.font(.caption)
				.foregroundStyle(.white.opacity(0.7))
				.lineLimit(1)
		}
	}
}

private struct SubtitleScaleOverlay: View {
	@ObservedObject var viewModel: PlayerViewModel
	let onClose: () -> Void

	var body: some View {
		Group {
			#if os(iOS)
			if #available(iOS 26.0, *) {
				content.glassEffect(.regular, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
			} else {
				materialContent
			}
			#else
			materialContent
			#endif
		}
		.shadow(color: .black.opacity(0.25), radius: 12, y: 4)
	}

	private var content: some View {
		VStack(spacing: 12) {
			HStack {
				Text(viewModel.str("subtitleSize", "Subtitle size"))
					.font(.headline)
				Spacer()
				Text(String(format: "%.1f×", viewModel.subtitleScale))
					.font(.subheadline.monospacedDigit())
					.foregroundStyle(.white.opacity(0.75))
				Button(action: onClose) {
					Image(systemName: "xmark.circle.fill")
						.font(.title3)
						.foregroundStyle(.white.opacity(0.75))
						.frame(width: 32, height: 32)
				}
				.buttonStyle(.plain)
				.accessibilityLabel(viewModel.str("close", "Close"))
			}

			Slider(
				value: Binding(
					get: { viewModel.subtitleScale },
					set: { viewModel.setSubtitleScale($0) }
				),
				in: 0.1 ... 3,
				step: 0.1,
				label: { Text(viewModel.str("subtitleSize", "Subtitle size")) },
				minimumValueLabel: { Text("A").font(.caption2) },
				maximumValueLabel: { Text("A").font(.title3) }
			)
			.tint(.white)
			.disabled(viewModel.subtitleScaleLocked)
			.accessibilityValue(Text(String(format: "%.1f×", viewModel.subtitleScale)))
		}
		.foregroundStyle(.white)
		.padding(16)
	}

	private var materialContent: some View {
		content.background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
	}
}

/// Gives a text that shrinks its narrowest width as its ideal one: ViewThatFits asks for the ideal width, and would drop
/// the text as soon as it had to shrink.
private struct NarrowestIdeal: Layout {
	/// Above barNote's 0.5: small letters are set wider apart, so at half its size a note still takes up to 0.56 of its width.
	static let scale: CGFloat = 0.6

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
		guard let text = subviews.first else { return .zero }
		var size = text.sizeThatFits(proposal)
		if proposal.width == nil { size.width *= Self.scale }
		return size
	}

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
	}
}

/// Bottom bar: the custom scrubber, then time labels with the wall-clock
/// finish time under the remaining time (JS TimeDisplay). The root overlay
/// positions the current chapter relative to this scrubber's anchor.
struct PlayerBottomBar: View {
	@ObservedObject var viewModel: PlayerViewModel
	/// The fast clock — time labels and the chapter caption tick off this.
	@ObservedObject var time: PlaybackTimeModel
	/// The remote screen's right side: "Ends at" and the duration on one line, in place of the time left.
	var showsDuration = false
	/// The trickplay bubble's height; the remote screen's is a little larger.
	var bubbleHeight = CGFloat(PlayerConstants.trickplayBubbleHeight)
	/// The audio screen's right side, in place of both: its note, then the time left.
	var audioTimes: AudioBarTimes?

	private static let endsAtFormatter: DateFormatter = {
		let formatter = DateFormatter()
		// The JS player renders hour12:false 2-digit — a fixed 24h format.
		formatter.dateFormat = "HH:mm"
		return formatter
	}()

	var body: some View {
		// A live stream has no timeline: the badge stands where a film has
		// its bar and its times.
		if viewModel.isLive {
			HStack(alignment: .center) {
				LiveBadge(
					text: viewModel.str("live", "LIVE"),
					fontSize: 12, horizontalPadding: 8, verticalPadding: 3
				)
				Spacer()
				sleepCountdown
			}
			.padding(.bottom, 8)
		} else {
			timeline
		}
	}

	@ViewBuilder
	private var timeline: some View {
		let position = viewModel.isScrubbing ? viewModel.scrubPosition : time.displayPosition
		let remaining = max(0, viewModel.duration - position)

		VStack(alignment: .leading, spacing: 6) {
			ScrubberView(viewModel: viewModel, time: time, bubbleHeight: bubbleHeight)
				.anchorPreference(
					key: PlayerChromeAnchorPreferenceKey.self,
					value: .bounds
				) { anchor in
					PlayerChromeAnchors(scrubber: anchor)
				}
			HStack(alignment: .top) {
				Text(formatTime(position))
					.fixedSize(horizontal: audioTimes != nil, vertical: false)
				Spacer()
				if let audioTimes {
					HStack(spacing: 8) {
						if let note = audioTimes.note {
							// Whole, or not there at all.
							ViewThatFits(in: .horizontal) {
								NarrowestIdeal { barNote(note) }
								Color.clear.frame(width: 0, height: 0)
							}
						}
						Text("-" + formatTime(audioTimes.remaining(
							positionSec: position, durationSec: viewModel.duration, speed: viewModel.speed
						)))
						.fixedSize(horizontal: true, vertical: false)
					}
				} else if showsDuration {
					HStack(spacing: 8) {
						if viewModel.duration > 0 && remaining > 0 { barNote(endsAtLabel(remaining: remaining)) }
						Text(formatTime(viewModel.duration))
					}
				} else {
				VStack(alignment: .trailing, spacing: 1) {
					Text("-" + formatTime(remaining))
					if viewModel.duration > 0 {
						Text(endsAtLabel(remaining: remaining))
							.font(.system(size: 10).monospacedDigit())
							.foregroundStyle(.white.opacity(0.55))
					}
					sleepCountdown
				}
				}
			}
			.font(.footnote.monospacedDigit())
			.foregroundStyle(.white.opacity(0.85))
			// The largest size at which "11:10:00" and "-11:10:00" stand side by side on a 320 pt screen. A cap, not a
			// scale to the width: both times keep one size, and the row one height whatever the time.
			.dynamicTypeSize(...(audioTimes == nil ? .accessibility5 : .accessibility2))
		}
		.padding(.bottom, 8)
		// The timeline runs left to right in every language: the bar's drag reads its x from the left edge, and
		// a mirrored layout drew the elapsed part from the right.
		.environment(\.layoutDirection, .leftToRight)
	}

	/// caption2 is the 11 pt it was at the default size and grows with Dynamic Type, on one line: a second one would push
	/// the remote screen's bottom row off it. It shrinks for width only; the row is offered less height than its times take.
	private func barNote(_ text: String) -> some View {
		Text(text)
			.font(.caption2.monospacedDigit())
			.lineLimit(1)
			.minimumScaleFactor(0.5)
			.fixedSize(horizontal: false, vertical: true)
			.foregroundStyle(.white.opacity(0.6))
	}

	@ViewBuilder
	private var sleepCountdown: some View {
		if viewModel.sleepTimerMinutes != nil, let end = viewModel.sleepTimerEndDate {
			// TimelineView ticks the label on its own — the
			// countdown must keep moving while paused, when the
			// display-link clock driving this bar is frozen.
			TimelineView(.periodic(from: .now, by: 1)) { context in
				HStack(spacing: 3) {
					Image(systemName: "moon.zzz.fill")
						.font(.system(size: 9))
					Text(formatTime(max(0, end.timeIntervalSince(context.date))))
						.font(.system(size: 10).monospacedDigit())
				}
				.foregroundStyle(.white.opacity(0.55))
			}
		}
	}

	/// Wall-clock finish time. The i18n template carries a %TIME% placeholder;
	/// translations without one (e.g. sv "slutar") get the time appended.
	private func endsAtLabel(remaining: Double) -> String {
		// Real remaining wall time, not speed-adjusted — matches the JS player.
		let time = Self.endsAtFormatter.string(from: Date().addingTimeInterval(remaining))
		let template = viewModel.str("endsAt", "Ends at %TIME%")
		if template.contains("%TIME%") {
			return template.replacingOccurrences(of: "%TIME%", with: time)
		}
		return "\(template) \(time)"
	}
}

// formatTime lives in Views/TimeFormatting.swift (shared with the tvOS UI).
#endif
