#if os(iOS) || os(tvOS)
import SwiftUI

// The people on screen: portrait, name and character. To read, not to press: neither view takes
// touches or the focus.

/// Apple TV: a list in the top corner, across from the title.
struct OnScreenPeoplePanel: View {
	@ObservedObject var model: OnScreenPeopleModel
	let imageHeaders: [String: String]?

	private static let maxWidth: CGFloat = 460

	var body: some View {
		// Empty, it draws nothing: the glass would stand there alone.
		ZStack(alignment: .topTrailing) {
			if !model.listed.isEmpty {
				VStack(alignment: .leading, spacing: 14) {
					ForEach(model.listed, id: \.id) { person in
						OnScreenPersonRow(person: person, imageHeaders: imageHeaders, portrait: 68,
							nameFont: .system(size: 25, weight: .semibold), roleFont: .system(size: 21))
							.transition(.opacity)
					}
				}
				.padding(18)
				.padding(.trailing, 14)
				.modifier(OnScreenGlass(shape: RoundedRectangle(cornerRadius: 34)))
				.frame(maxWidth: Self.maxWidth, alignment: .trailing)
				.transition(.opacity)
			}
		}
		.animation(.easeInOut(duration: 0.25), value: model.listed.map(\.id))
		.allowsHitTesting(false)
	}
}

/// iPhone and iPad: cards side by side under the title, where they cover the fewest faces.
struct OnScreenPeopleStrip: View {
	@ObservedObject var model: OnScreenPeopleModel
	let imageHeaders: [String: String]?

	var body: some View {
		Group {
			if #available(iOS 16.0, tvOS 16.0, *) {
				// As few rows as fit, since they reach for the controls in the middle: long names are cut before a
				// row more is taken. The last is for the narrowest window of an iPad.
				ViewThatFits(in: .horizontal) {
					cards(inRowsOf: OnScreenConstants.maxShown, textWidth: 140)
					cards(inRowsOf: 3, textWidth: 140)
					cards(inRowsOf: 2, textWidth: 140)
					cards(inRowsOf: 2, textWidth: 98)
					cards(inRowsOf: 1, textWidth: 140)
				}
			} else {
				cards(inRowsOf: 2, textWidth: 98)
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.animation(.easeInOut(duration: 0.25), value: model.listed.map(\.id))
		.allowsHitTesting(false)
	}

	private func cards(inRowsOf count: Int, textWidth: CGFloat) -> some View {
		VStack(alignment: .leading, spacing: 8) {
			ForEach(Array(stride(from: 0, to: model.listed.count, by: count)), id: \.self) { start in
				HStack(spacing: 8) {
					ForEach(model.listed[start..<min(start + count, model.listed.count)], id: \.id) { person in
						OnScreenPersonRow(
							person: person, imageHeaders: imageHeaders, portrait: 34,
							nameFont: .footnote.weight(.semibold), roleFont: .caption2, textWidth: textWidth
						)
						.padding(4)
						.padding(.trailing, 10)
						.modifier(OnScreenGlass(shape: Capsule()))
						.transition(.opacity)
					}
				}
			}
		}
	}
}

private struct OnScreenPersonRow: View {
	let person: OnScreenPersonRecord
	let imageHeaders: [String: String]?
	let portrait: CGFloat
	let nameFont: Font
	let roleFont: Font
	/// Longer names and characters are cut here; nil leaves it to the room there is.
	var textWidth: CGFloat?

	var body: some View {
		HStack(spacing: portrait / 4) {
			if let url = URL(string: person.imageUrl) {
				RemoteImage(url: url, headers: imageHeaders) { Color.white.opacity(0.15) }
					// Portraits are tall, the face in their upper half.
					.frame(width: portrait, height: portrait * 1.5)
					.frame(width: portrait, height: portrait, alignment: .top)
					.clipShape(Circle())
			}
			if #available(iOS 16.0, tvOS 16.0, *), let textWidth {
				AtMostWide(width: textWidth) { texts }
			} else {
				texts
			}
		}
		.accessibilityElement(children: .combine)
	}

	private var texts: some View {
		VStack(alignment: .leading, spacing: 1) {
			Text(person.name).font(nameFont).foregroundStyle(.white)
			if let role = person.role, !role.isEmpty {
				Text(role).font(roleFont).foregroundStyle(.white.opacity(0.7))
			}
		}
		.lineLimit(1)
	}
}

/// As wide as its content, up to a limit. A frame with a `maxWidth` takes all of it when there is room.
@available(iOS 16.0, tvOS 16.0, *)
private struct AtMostWide: Layout {
	let width: CGFloat

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
		guard let content = subviews.first else { return .zero }
		let wanted = min(content.sizeThatFits(.unspecified).width, width)
		return content.sizeThatFits(ProposedViewSize(width: wanted, height: proposal.height))
	}

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
	}
}

private struct OnScreenGlass<Outline: Shape>: ViewModifier {
	let shape: Outline

	func body(content: Content) -> some View {
		if #available(iOS 26.0, tvOS 26.0, *) {
			content.glassEffect(.regular, in: shape)
		} else {
			content.background(.black.opacity(0.55), in: shape)
		}
	}
}
#endif
