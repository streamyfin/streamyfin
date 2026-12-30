#if os(iOS)
import SwiftUI

/// What the device shows where the video was while an external display plays it,
/// above the center controls so the play button stays clear. Not tappable: the
/// tap surface under it keeps working.
struct ExternalDisplayIndicator: View {
	let text: String

	var body: some View {
		VStack(spacing: 10) {
			Image(systemName: "tv")
				.font(.system(size: 34, weight: .regular))
			Text(text)
				.font(.subheadline.weight(.semibold))
				.multilineTextAlignment(.center)
		}
		.foregroundStyle(.white.opacity(0.75))
		.padding(.horizontal, 32)
		.frame(maxWidth: .infinity, maxHeight: .infinity)
		// Lifts the block about 100 points above the center of the screen,
		// clear of the play and skip buttons.
		.padding(.bottom, 200)
		.allowsHitTesting(false)
		.accessibilityElement(children: .combine)
	}
}
#endif
