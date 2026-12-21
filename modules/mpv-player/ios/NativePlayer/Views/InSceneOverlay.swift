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
			.transition(.opacity)
		}
	}
}

/// Who is on screen, from the X-Ray plugin's timeline: each person's headshot, name and character, leading roles
/// first. Shared by the iOS touch chrome and the tvOS status layer, which scales it up for viewing distance.
struct InSceneOverlay: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var time: PlaybackTimeModel

	private static let imageSize: CGFloat = 32

	var body: some View {
		let people = viewModel.peopleInScene(at: time.displayPosition)
		VStack(alignment: .leading, spacing: 8) {
			Text(viewModel.str("inScene", "In scene"))
				.font(.caption.weight(.semibold))
				.foregroundStyle(.white.opacity(0.6))
			if people.isEmpty {
				Text(viewModel.str("noOneInScene", "No one recognized in this scene"))
					.font(.caption)
					.foregroundStyle(.white.opacity(0.8))
			} else {
				ForEach(people.indices, id: \.self) { index in
					row(people[index])
				}
			}
		}
		.foregroundStyle(.white)
		.padding(10)
		.frame(maxWidth: 260, alignment: .leading)
		.background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 10))
		#if os(iOS)
		.onTapGesture { viewModel.showInScene = false }
		#endif
		.animation(.easeInOut(duration: 0.2), value: people.map(\.name))
	}

	private func row(_ person: XRayPersonRecord) -> some View {
		HStack(spacing: 8) {
			headshot(person)
				.frame(width: Self.imageSize, height: Self.imageSize)
				.clipShape(Circle())
			VStack(alignment: .leading, spacing: 1) {
				Text(person.name)
					.font(.footnote.weight(.semibold))
					.lineLimit(1)
				if let role = person.role, !role.isEmpty {
					Text(role)
						.font(.caption2)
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
			RemoteImage(url: url, headers: viewModel.imageHeaders) { placeholder }
		} else {
			placeholder
		}
	}

	private var placeholder: some View {
		Circle()
			.fill(.white.opacity(0.15))
			.overlay(
				Image(systemName: "person.fill")
					.font(.system(size: 14))
					.foregroundStyle(.white.opacity(0.6))
			)
	}
}
#endif
