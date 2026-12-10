#if os(iOS)
import SwiftUI

/// Preview thumbnail bubble shown above the scrubber thumb while dragging.
/// The tvOS chrome has its own preview (TVTrickplayCard), built as an episode
/// poster, so this one stays phone-shaped.
/// Loads are keyed on the bucketed tile index, so scrubbing across one tile
/// issues exactly one fetch — .task(id:) naturally debounces.
struct TrickplayBubbleView: View {
	let provider: TrickplayProvider
	let positionSec: Double
	/// Chapter at the scrub position (JS bubble shows it over the thumbnail).
	var chapterName: String?
	/// The local player's by default; the remote screen's is a little larger.
	var height = CGFloat(PlayerConstants.trickplayBubbleHeight)

	@State private var image: UIImage?

	var body: some View {
		VStack(spacing: 4) {
			ZStack {
				RoundedRectangle(cornerRadius: 8)
					.fill(.black.opacity(0.8))
				if let image {
					Image(uiImage: image)
						.resizable()
						.aspectRatio(contentMode: .fill)
						.clipShape(RoundedRectangle(cornerRadius: 8))
				}
			}
			.frame(width: height * provider.aspectRatio, height: height)
			.overlay(
				RoundedRectangle(cornerRadius: 8)
					.stroke(.white.opacity(0.3), lineWidth: 1)
			)

			if let chapterName {
				Text(chapterName)
					.font(.caption2)
					.foregroundStyle(.white.opacity(0.9))
					.lineLimit(1)
					.frame(maxWidth: height * provider.aspectRatio)
			}

			Text(formatTime(positionSec))
				.font(.caption.monospacedDigit())
				.foregroundStyle(.white)
				.padding(.horizontal, 6)
				.padding(.vertical, 2)
				.background(.black.opacity(0.6), in: Capsule())
		}
		.task(id: provider.tileIndex(forSeconds: positionSec)) {
			image = await provider.thumbnail(forSeconds: positionSec)
		}
	}
}
#endif
