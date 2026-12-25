import SwiftUI

/// The remote screen's column inside its scrolling view: the slots, the fixed gaps above them, and the free height where
/// `spaces` says. Apart from the screen, and without UIKit, so the Mac can lay it out in a test (RemoteColumnStackTests).
struct RemoteColumnStack<SlotView: View>: View {
	let arrangement: RemoteArrangement
	let gaps: [Double]
	/// The height the slots, the gaps and the spacers share; the column is taller only when its slots are.
	let height: CGFloat
	@ViewBuilder let slot: (RemoteSlot) -> SlotView
	@Environment(\.displayScale) private var displayScale

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			// The two ends' shares stand beside the slots, not in them: a stack shares its height between
			// its children, so a spacer sharing one with a taller slot would get less.
			if arrangement.spaces.contains(0) { Spacer(minLength: 0) }
			ForEach(Array(arrangement.column.enumerated()), id: \.element) { index, item in
				spaced(index) { slot(item) }
			}
			if arrangement.spaces.contains(arrangement.column.count) { Spacer(minLength: 0) }
		}
		.frame(maxWidth: .infinity, minHeight: height, alignment: .top)
		// Sized by its slots and `height` alone, so the spacers share `height`, never the viewport.
		.fixedSize(horizontal: false, vertical: true)
	}

	/// A column slot with the free height `spaces` gives it above it; the column's two ends have theirs beside the slots.
	/// Nested, so the column's own gap is not added around the spacer.
	private func spaced<Content: View>(_ index: Int, @ViewBuilder _ content: () -> Content) -> some View {
		VStack(alignment: .leading, spacing: 0) {
			// The fixed gap first, as the stack's spacing put it, then the share of the free height. Floored to the
			// pixel: rounded up, two gaps could leave the column a pixel to scroll.
			if index > 0 { Color.clear.frame(height: floor(CGFloat(gaps[index]) * displayScale) / displayScale) }
			if index > 0 && arrangement.spaces.contains(index) { Spacer(minLength: 0) }
			// At its own height, never squeezed: the free height is shared between these stacks, and a title taller than its
			// share lost a line with room to spare. The artwork then grew back over that room, and the title asked for it again.
			content().fixedSize(horizontal: false, vertical: true)
		}
	}
}

/// The column's slots, their own heights added up, without the gaps and spacers between them.
struct RemoteColumnSlotsHeightKey: PreferenceKey {
	static let defaultValue: CGFloat = 0

	static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
		value += nextValue()
	}
}
