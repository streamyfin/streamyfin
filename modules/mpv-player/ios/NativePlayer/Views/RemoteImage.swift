#if os(iOS) || os(tvOS)
import SwiftUI

/// `AsyncImage` that can carry custom proxy auth headers.
///
/// The player loads a few thumbnails itself (episode list, next episode), and
/// behind an access gateway those URLs need the same headers as the stream —
/// which `AsyncImage(url:)` has no way to send.
struct RemoteImage<Placeholder: View>: View {
	let url: URL
	let headers: [String: String]?
	@ViewBuilder var placeholder: () -> Placeholder

	@State private var image: UIImage?

	var body: some View {
		Group {
			if let image {
				Image(uiImage: image).resizable().aspectRatio(contentMode: .fill)
			} else {
				placeholder()
			}
		}
		.task(id: url) { await load() }
	}

	private func load() async {
		let loaded = await RemoteImageLoader.shared.load(url, headers: headers) { UIImage(data: $0) }
		// The next address's own load is on its way.
		if !Task.isCancelled { image = loaded }
	}
}
#endif
