#if os(iOS) || os(tvOS)
import SwiftUI

/// The In scene panel where the touch player draws it: top right, under the bar, across from the technical info.
/// Shown while the controls are, or while paused, as the X-Ray plugin's web overlay is.
struct InSceneLayer: View {
	@ObservedObject var viewModel: PlayerViewModel

	var body: some View {
		if viewModel.showInScene, viewModel.xray != nil, viewModel.controlsVisible || !viewModel.isPlaying {
			VStack {
				HStack {
					Spacer()
					InSceneOverlay(viewModel: viewModel, time: viewModel.time)
				}
				Spacer()
			}
			.padding(.top, 56)
			.padding(.trailing, 24)
			// Information only, like the technical info: taps reach the video and toggle the controls.
			.allowsHitTesting(false)
			.transition(.opacity)
		}
	}
}

/// Who is on screen, from the X-Ray plugin's timeline: each person's headshot, name and character, leading roles
/// first. Shared by the iOS touch chrome and the tvOS status layer. Each gets its own sizes: the phone's read too
/// small on an iPad, and on tvOS the text styles are already sized for the room, so scaling them up made the names
/// as large as the title. The TV sizes follow the TV chrome's own fixed sizes (time 26, labels 20).
struct InSceneOverlay: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var time: PlaybackTimeModel

	private struct Metrics {
		let title: Font
		let name: Font
		let role: Font
		let image: CGFloat
		let spacing: CGFloat
		let padding: CGFloat
		let width: CGFloat
		let corner: CGFloat

		static let phone = Metrics(
			title: .caption.weight(.semibold), name: .subheadline.weight(.semibold), role: .footnote,
			image: 36, spacing: 8, padding: 10, width: 260, corner: 10)
		static let pad = Metrics(
			title: .subheadline.weight(.semibold), name: .body.weight(.semibold), role: .subheadline,
			image: 52, spacing: 12, padding: 16, width: 380, corner: 14)
		static let tv = Metrics(
			title: .system(size: 20, weight: .semibold), name: .system(size: 24, weight: .semibold),
			role: .system(size: 20), image: 64, spacing: 16, padding: 20, width: 460, corner: 16)
	}

	#if os(tvOS)
	private let metrics = Metrics.tv
	#else
	@Environment(\.horizontalSizeClass) private var sizeClass
	private var metrics: Metrics { sizeClass == .regular ? .pad : .phone }
	#endif

	private var imageSize: CGFloat { metrics.image }

	var body: some View {
		let people = viewModel.peopleInScene(at: time.displayPosition)
		VStack(alignment: .leading, spacing: metrics.spacing) {
			Text(viewModel.str("inScene", "In scene"))
				.font(metrics.title)
				.foregroundStyle(.white.opacity(0.6))
			if people.isEmpty {
				Text(viewModel.str("noOneInScene", "No one recognized in this scene"))
					.font(metrics.role)
					.foregroundStyle(.white.opacity(0.8))
			} else {
				ForEach(people.indices, id: \.self) { index in
					row(people[index])
				}
			}
		}
		.foregroundStyle(.white)
		.padding(metrics.padding)
		.frame(maxWidth: metrics.width, alignment: .leading)
		.background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: metrics.corner))
		.animation(.easeInOut(duration: 0.2), value: people.map(\.name))
	}

	private func row(_ person: XRayPersonRecord) -> some View {
		HStack(spacing: metrics.spacing * 0.75) {
			headshot(person)
				.frame(width: imageSize, height: imageSize)
				.clipShape(Circle())
			VStack(alignment: .leading, spacing: 2) {
				Text(person.name)
					.font(metrics.name)
					.lineLimit(1)
				if let role = person.role, !role.isEmpty {
					Text(role)
						.font(metrics.role)
						.foregroundStyle(.white.opacity(0.6))
						.lineLimit(1)
				}
			}
		}
		.accessibilityElement(children: .combine)
	}

	@ViewBuilder
	private func headshot(_ person: XRayPersonRecord) -> some View {
		if let string = person.imageUrl, let url = URL(string: string) {
			// Keyed on the URL: a row reused for the next person starts from the placeholder, never the last face.
			RemoteImage(url: url, headers: viewModel.imageHeaders) { placeholder }
				.id(url)
		} else {
			placeholder
		}
	}

	private var placeholder: some View {
		Circle()
			.fill(.white.opacity(0.15))
			.overlay(
				Image(systemName: "person.fill")
					.font(.system(size: imageSize * 0.45))
					.foregroundStyle(.white.opacity(0.6))
			)
	}
}
#endif
