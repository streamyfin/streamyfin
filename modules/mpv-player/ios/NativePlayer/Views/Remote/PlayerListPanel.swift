#if os(iOS)
import SwiftUI
import UIKit

/// The audio screen's list: the queue, a playlist to choose, a name to type in the rows' place, or a book's panes. A
/// sheet of the system's own, or `inPanel`, drawn in the iPad's panel with its own handle. It decides nothing: what it shows and what each gesture asks come from
/// PlayerListPanelModel. Twin: PlayerListPanel.kt.
struct PlayerListPanel: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState
	private let inPanel: Bool
	/// How far a drag from the header holds the panel's list down.
	@State private var dragged: CGFloat = 0
	/// What was last published: once JS takes the list away, the sheet slides down on it, not on nothing.
	@State private var last: PlayerListPanelModel
	@State private var onScreen = RowsOnScreen()
	// Dynamic Type: each size grows with the text style it stands for, as Android's sp do.
	@ScaledMetric(relativeTo: .title3) private var headingSize = CGFloat(PlayerConstants.listHeadingSize)
	@ScaledMetric(relativeTo: .callout) private var titleSize = CGFloat(PlayerConstants.listTitleSize)
	@ScaledMetric(relativeTo: .footnote) private var textSize = CGFloat(PlayerConstants.listTextSize)
	@ScaledMetric(relativeTo: .subheadline) private var bodySize = CGFloat(PlayerConstants.listBodySize)
	@ScaledMetric(relativeTo: .subheadline) private var numberWidth = CGFloat(PlayerConstants.listNumberWidth)
	@ScaledMetric(relativeTo: .headline) private var emptyTitleSize = CGFloat(PlayerConstants.listEmptyTitleSize)

	init(viewModel: PlayerViewModel, screen: RemoteScreenState, inPanel: Bool = false) {
		self.viewModel = viewModel
		self.screen = screen
		self.inPanel = inPanel
		_last = State(initialValue: screen.audioList)
	}

	private var panel: PlayerListPanelModel { screen.audioList.list == nil ? last : screen.audioList }
	/// Read from the screen: a sheet is outside the environment the screen sets its accent in.
	private var accent: Color { remoteColor(screen.colors.accent) }
	private let secondary = Color.white.opacity(PlayerConstants.listSecondaryOpacity)
	private let fill = Color.white.opacity(PlayerConstants.listFillOpacity)

	var body: some View {
		Group {
			if inPanel {
				content
					.background(
						UnevenRoundedRectangle(
							topLeadingRadius: PlayerConstants.panelRadius, topTrailingRadius: PlayerConstants.panelRadius
						)
						.fill(remoteColor(PlayerConstants.listSheetColor))
						.ignoresSafeArea(edges: .bottom)
					)
					.overlay(alignment: .top) { handle }
					.offset(y: dragged)
					.environment(\.colorScheme, .dark)
			} else {
				content
					.background(remoteColor(PlayerConstants.listSheetColor).ignoresSafeArea())
					.presentationDetents([.large])
					.presentationDragIndicator(.visible)
					// On a phone on its side too: there the system makes it full screen, which no swipe closes.
					.presentationCompactAdaptation(horizontal: .sheet, vertical: .sheet)
					.preferredColorScheme(.dark)
			}
		}
		.onChange(of: screen.audioList) { if $0.list != nil { last = $0 } }
		.onChange(of: screen.audioList.announcement) { said in
			if let said { UIAccessibility.post(notification: .announcement, argument: said) }
		}
	}

	/// The system's grabber, which only a sheet has; a press closes too.
	private var handle: some View {
		Button {
			screen.askList { $0.close() }
		} label: {
			Capsule()
				.fill(.white.opacity(PlayerConstants.listHandleOpacity))
				.frame(width: PlayerConstants.listHandleWidth, height: PlayerConstants.listHandleHeight)
				.frame(width: PlayerConstants.listHandleTouchWidth, height: PlayerConstants.listHeaderTop)
				.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.simultaneousGesture(closingDrag)
		.accessibilityLabel(viewModel.str("close", "Close"))
	}

	/// Beside the tabs' own scroll and presses; the rows keep theirs. The sheet has the system's.
	private var closingDrag: some Gesture {
		DragGesture(coordinateSpace: .global)
			.onChanged { dragged = max($0.translation.height, 0) }
			.onEnded { drag in
				if RemoteGestures.listShouldCloseOnDrag(
					distance: Double(drag.translation.height), velocity: Double(drag.velocity.height)
				) {
					screen.askList { $0.close() }
				}
				withAnimation(.easeInOut(duration: PlayerConstants.listSlideMs / 1000)) { dragged = 0 }
			}
	}

	private var content: some View {
		VStack(alignment: .leading, spacing: 0) {
			if let prompt = panel.prompt {
				PlayerListPromptForm(
					prompt: prompt, accent: accent, canSubmit: panel.canSubmit,
					onSubmit: { text in screen.askList { $0.submit(text) } },
					onLeave: { screen.askList { $0.leavePrompt() } }
				)
			} else if let list = panel.list {
				header(list)
					.frame(maxWidth: .infinity, alignment: .leading)
					.contentShape(Rectangle())
					.simultaneousGesture(closingDrag, including: inPanel ? .all : .subviews)
				// Each pane opens on its own row: the scroll is not carried from one to the other.
				rows(list).id(list.id)
			}
		}
		.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
	}

	private func header(_ list: PlayerList) -> some View {
		VStack(alignment: .leading, spacing: PlayerConstants.listHeaderGap) {
			if list.tabs.isEmpty {
				Text(list.title)
					.font(.system(size: headingSize, weight: .bold))
					.foregroundStyle(.white)
					.accessibilityAddTraits(.isHeader)
			} else {
				tabs(list)
			}
			HStack(spacing: PlayerConstants.listCastGap) {
				if panel.namesOutput, let tv = screen.audio?.outputName {
					CastGlyph(connected: true)
						.fill(accent)
						.frame(width: PlayerConstants.listCastSize, height: PlayerConstants.listCastSize)
						.accessibilityHidden(true)
					Text(tv).fontWeight(.semibold).foregroundStyle(accent).lineLimit(1)
				}
				// The line keeps its height without a caption.
				Text(list.caption ?? " ").foregroundStyle(secondary).accessibilityHidden(list.caption == nil)
			}
			if let note = list.note { Text(note).foregroundStyle(secondary) }
			if let error = list.error { Text(error).foregroundStyle(.red) }
		}
		.font(.system(size: textSize))
		.padding(.horizontal, PlayerConstants.listSideMargin)
		.padding(.top, PlayerConstants.listHeaderTop)
		.padding(.bottom, PlayerConstants.listHeaderBottom)
	}

	/// On one line whatever the text size: past the sheet's width it scrolls sideways, to the pane shown.
	private func tabs(_ list: PlayerList) -> some View {
		ScrollViewReader { proxy in
			ScrollView(.horizontal, showsIndicators: false) {
				HStack(spacing: PlayerConstants.listTabGap) {
					ForEach(list.tabs) { tab in
						let shown = tab.id == list.id
						Button {
							screen.askList { $0.selectTab(tab.id) }
						} label: {
							Text(tab.title)
								.font(.system(size: headingSize, weight: .bold))
								.foregroundStyle(.white.opacity(shown ? 1 : PlayerConstants.listTabOpacity))
								.lineLimit(1)
								.padding(.vertical, PlayerConstants.listTabTouchOutset)
								.contentShape(Rectangle())
						}
						.buttonStyle(.plain)
						.accessibilityAddTraits(shown ? .isSelected : [])
						.id(tab.id)
					}
				}
				.padding(.horizontal, PlayerConstants.listSideMargin)
			}
			// In the middle, so that what is left of its neighbours shows there are more.
			.onAppear { proxy.scrollTo(list.id, anchor: .center) }
			.onChange(of: list.id) { id in withAnimation { proxy.scrollTo(id, anchor: .center) } }
			// A turned screen leaves the row where the other width put it.
			.background(GeometryReader { room in
				Color.clear.onChange(of: room.size.width) { _ in
					DispatchQueue.main.async { proxy.scrollTo(list.id, anchor: .center) }
				}
			})
		}
		// From edge to edge, and over the caption: neither takes room from the header.
		.padding(.horizontal, -PlayerConstants.listSideMargin)
		.padding(.vertical, -PlayerConstants.listTabTouchOutset)
		.zIndex(1)
	}

	private func rows(_ list: PlayerList) -> some View {
		// The current row and those above it apart from what comes after: a row dropped above them goes back by itself,
		// and the label between the two stays where it is.
		let split = panel.rows.firstIndex { $0.id == list.currentId }.map { $0 + 1 } ?? 0
		return ScrollViewReader { proxy in
			List {
				if let action = list.action { plain(actionRow(action)) }
				if panel.rows.isEmpty { plain(empty(list)) }
				group(0..<split, list)
				if split < panel.rows.count, let label = panel.label(above: panel.rows[split]) {
					plain(rowLabel(label))
				}
				group(split..<panel.rows.count, list)
			}
			.listStyle(.plain)
			.scrollContentBackground(.hidden)
			.environment(\.defaultMinListRowHeight, 0)
			.onAppear {
				onScreen.first = panel.rows.first?.id
				// The first row is at the top already, with what stands above it.
				if let target = panel.scrollTarget(), target != panel.rows.first?.id { proxy.scrollTo(target, anchor: .top) }
			}
			// Another window: the row at the top of the screen stays there, and a list at its top stays at its top.
			.onChange(of: list.offset) { _ in
				let atTop = onScreen.first.map(onScreen.ids.contains) ?? false
				onScreen.first = panel.rows.first?.id
				let top = atTop ? panel.rows.first : panel.rows.first { onScreen.ids.contains($0.id) }
				if let top { proxy.scrollTo(top.id, anchor: .top) }
			}
		}
	}

	private func group(_ indexes: Range<Int>, _ list: PlayerList) -> some View {
		ForEach(indexes.map { (index: $0, row: panel.rows[$0]) }, id: \.row.id) { index, row in
			plain(
				VStack(alignment: .leading, spacing: 0) {
					if row.id == list.currentId, let label = panel.label(above: row) { rowLabel(label) }
					rowLine(row, current: row.id == list.currentId)
				}
			)
			.moveDisabled(!panel.canMove(row))
			.onAppear {
				onScreen.ids.insert(row.id)
				screen.askList { $0.edge(visible: index) }
			}
			.onDisappear { onScreen.ids.remove(row.id) }
		}
		.onMove { source, destination in
			guard let from = source.first else { return }
			// SwiftUI counts the destination with the row still in place.
			let to = destination > from ? destination - 1 : destination
			screen.moveListRow(from: indexes.lowerBound + from, to: indexes.lowerBound + to)
		}
	}

	private func plain<Row: View>(_ row: Row) -> some View {
		row
			.listRowInsets(EdgeInsets())
			.listRowSeparator(.hidden)
			.listRowBackground(Color.clear)
	}

	private func rowLabel(_ text: String) -> some View {
		Text(text)
			.font(.system(size: textSize, weight: .semibold))
			.foregroundStyle(secondary)
			.padding(.horizontal, PlayerConstants.listSideMargin)
			.padding(.top, PlayerConstants.listLabelTop)
			.padding(.bottom, PlayerConstants.listLabelBottom)
	}

	@ViewBuilder private func empty(_ list: PlayerList) -> some View {
		if let title = list.emptyTitle {
			VStack(spacing: 0) {
				Image(systemName: "bookmark")
					.font(.system(size: PlayerConstants.listEmptyGlyphSize))
					.accessibilityHidden(true)
				Text(title)
					.font(.system(size: emptyTitleSize, weight: .semibold))
					.foregroundStyle(.white)
					.padding(.top, PlayerConstants.listEmptyTitleTop)
				Text(list.emptyText).font(.system(size: bodySize)).padding(.top, PlayerConstants.listEmptyTextTop)
			}
			.foregroundStyle(secondary)
			.multilineTextAlignment(.center)
			.frame(maxWidth: .infinity)
			.padding(.horizontal, PlayerConstants.listEmptyPadding)
			.padding(.top, PlayerConstants.listEmptyTop)
		} else {
			Text(list.emptyText)
				.font(.system(size: titleSize))
				.foregroundStyle(secondary)
				.multilineTextAlignment(.center)
				.frame(maxWidth: .infinity)
				.padding(PlayerConstants.listEmptyPadding)
		}
	}

	private func actionRow(_ action: PlayerListActionRow) -> some View {
		Button {
			screen.askList { $0.pressAction() }
		} label: {
			HStack(spacing: PlayerConstants.listRowGap) {
				boxed("plus")
				Text(action.title).font(.system(size: titleSize, weight: .medium)).lineLimit(1)
				Spacer(minLength: 0)
				if action.showsPosition {
					PlayerListPosition(time: viewModel.time).font(.system(size: textSize)).foregroundStyle(secondary)
				}
			}
			.foregroundStyle(accent)
			.padding(.horizontal, PlayerConstants.listSideMargin)
			.frame(minHeight: PlayerConstants.listRowHeight)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
	}

	private func rowLine(_ row: PlayerListRow, current: Bool) -> some View {
		let hasTarget = (current && !panel.showsProgress(on: row)) || row.mark != nil || panel.canRemove(row) || panel.canMove(row)
		return HStack(spacing: 0) {
			Button {
				screen.askList { $0.list.map { .play(list: $0.id, id: row.id) } }
			} label: {
				rowContent(row, current: current)
			}
			.buttonStyle(.plain)
			.accessibilityValue(
				[current ? viewModel.str("listPlaying", "Now playing") : nil, row.mark].compactMap { $0 }.joined(separator: ", ")
			)
			if panel.canRemove(row) {
				Button {
					screen.askList { $0.list.map { .remove(list: $0.id, id: row.id) } }
				} label: {
					target(panel.removesWithABin ? "trash" : "xmark", secondary)
				}
				.buttonStyle(.plain)
				.accessibilityLabel(viewModel.str("listRemove", "Remove"))
			}
			if panel.canMove(row) {
				target("line.3.horizontal", secondary).accessibilityLabel(viewModel.str("listMove", "Reorder"))
			}
		}
		.padding(.leading, PlayerConstants.listSideMargin)
		.padding(.trailing, hasTarget ? PlayerConstants.listTargetMargin : PlayerConstants.listSideMargin)
		.frame(minHeight: PlayerConstants.listRowHeight)
	}

	private func rowContent(_ row: PlayerListRow, current: Bool) -> some View {
		let progress = panel.showsProgress(on: row)
		return HStack(spacing: 0) {
			HStack(spacing: PlayerConstants.listRowGap) {
				lead(row, current: current)
				VStack(alignment: .leading, spacing: 0) {
					Text(row.title)
						.font(.system(size: titleSize, weight: current ? .semibold : .medium))
						.foregroundStyle(current ? accent : .white)
					if let subtitle = row.subtitle {
						Text(subtitle).font(.system(size: textSize)).foregroundStyle(secondary).padding(.top, 1)
					}
					if progress {
						PlayerListProgress(time: viewModel.time, duration: viewModel.duration, accent: accent)
							.padding(.top, PlayerConstants.listProgressTop)
					}
				}
				.lineLimit(1)
				// The bar takes all the width there is; what is on the right keeps its own.
				.layoutPriority(1)
				Spacer(minLength: 0)
				if let trailing = row.trailing {
					Text(trailing)
						.font(.system(size: textSize).monospacedDigit())
						.foregroundStyle(secondary)
						.lineLimit(1)
						.fixedSize()
				}
			}
			// Said by the row's value.
			if row.busy != nil {
				// In the check's place and room: what takes over from it moves nothing.
				ProgressView()
					.tint(accent)
					.frame(width: PlayerConstants.remoteButtonSmall, height: PlayerConstants.remoteButtonSmall)
					.accessibilityHidden(true)
			} else if row.check != nil {
				target("checkmark", accent).accessibilityHidden(true)
			}
			if current, !progress { target("chart.bar.fill", accent).accessibilityHidden(true) }
		}
		.contentShape(Rectangle())
	}

	@ViewBuilder private func lead(_ row: PlayerListRow, current: Bool) -> some View {
		if let number = row.number {
			Text(number)
				.font(.system(size: bodySize).monospacedDigit())
				.foregroundStyle(current ? accent : secondary)
				.fixedSize()
				.frame(minWidth: numberWidth, alignment: .leading)
		} else if row.icon == "bookmark" {
			boxed("bookmark").foregroundStyle(.white)
		} else {
			artwork(row)
		}
	}

	/// A drawing in the image's place.
	private func boxed(_ symbol: String) -> some View {
		Image(systemName: symbol)
			.font(.system(size: PlayerConstants.listGlyphSize, weight: .semibold))
			.frame(width: PlayerConstants.listImageSize, height: PlayerConstants.listImageSize)
			.background(fill, in: RoundedRectangle(cornerRadius: PlayerConstants.listImageRadius))
			.accessibilityHidden(true)
	}

	private func artwork(_ row: PlayerListRow) -> some View {
		Group {
			if let uri = row.imageUrl, let url = URL(string: uri) {
				RemoteImage(url: url, headers: viewModel.imageHeaders) { fill }
			} else {
				fill
			}
		}
		.frame(width: PlayerConstants.listImageSize, height: PlayerConstants.listImageSize)
		.clipShape(RoundedRectangle(cornerRadius: PlayerConstants.listImageRadius))
		.accessibilityHidden(true)
	}

	private func target(_ symbol: String, _ color: Color) -> some View {
		Image(systemName: symbol)
			.font(.system(size: PlayerConstants.listGlyphSize, weight: .semibold))
			.foregroundStyle(color)
			.frame(width: PlayerConstants.remoteButtonSmall, height: PlayerConstants.remoteButtonSmall)
			.contentShape(Rectangle())
	}
}

/// Where the bar is, on the action row's right. A view of its own: it alone follows the clock, not the panel.
private struct PlayerListPosition: View {
	@ObservedObject var time: PlaybackTimeModel

	var body: some View {
		// The second begun, as the bookmarks' own times are written (formatClock).
		Text(formatTime(time.displayPosition.rounded(.down))).monospacedDigit().lineLimit(1).fixedSize()
	}
}

/// The bar again, under the current row's title. It alone follows the clock, as above.
private struct PlayerListProgress: View {
	@ObservedObject var time: PlaybackTimeModel
	let duration: Double
	let accent: Color

	var body: some View {
		let played = duration > 0 ? min(max(time.displayPosition / duration, 0), 1) : 0
		GeometryReader { room in
			Color.white.opacity(PlayerConstants.listProgressOpacity)
				.overlay(alignment: .leading) { accent.frame(width: room.size.width * played) }
		}
		.frame(height: PlayerConstants.listProgressHeight)
		.clipShape(RoundedRectangle(cornerRadius: PlayerConstants.listProgressRadius))
		.accessibilityHidden(true)
	}
}

/// Which rows are on screen, and which one the list starts on. A reference: following them draws nothing again.
private final class RowsOnScreen {
	var ids: Set<String> = []
	var first: String?
}

/// The name field in the rows' place. The text typed lives here: a list published again (an error, a wait, a second of
/// the timer) leaves it alone.
private struct PlayerListPromptForm: View {
	let prompt: PlayerListPrompt
	let accent: Color
	let canSubmit: (String) -> Bool
	let onSubmit: (String) -> Void
	let onLeave: () -> Void
	private static let confirmId = "confirm"
	@State private var text: String
	@ScaledMetric(relativeTo: .title3) private var headingSize = CGFloat(PlayerConstants.listHeadingSize)
	@ScaledMetric(relativeTo: .callout) private var titleSize = CGFloat(PlayerConstants.listTitleSize)
	@ScaledMetric(relativeTo: .footnote) private var textSize = CGFloat(PlayerConstants.listTextSize)

	init(
		prompt: PlayerListPrompt, accent: Color, canSubmit: @escaping (String) -> Bool, onSubmit: @escaping (String) -> Void,
		onLeave: @escaping () -> Void
	) {
		self.prompt = prompt
		self.accent = accent
		self.canSubmit = canSubmit
		self.onSubmit = onSubmit
		self.onLeave = onLeave
		_text = State(initialValue: prompt.value)
	}

	var body: some View {
		// It scrolls: with the keyboard up on a short screen, a phone on its side, the button would be under it.
		ScrollViewReader { proxy in
			ScrollView {
				VStack(alignment: .leading, spacing: PlayerConstants.listRowGap) {
					HStack(spacing: 0) {
						Text(prompt.title)
							.font(.system(size: headingSize, weight: .bold))
							.foregroundStyle(.white)
							.accessibilityAddTraits(.isHeader)
						Spacer(minLength: 0)
						Button(action: onLeave) {
							Image(systemName: "xmark")
								.font(.system(size: PlayerConstants.listGlyphSize, weight: .semibold))
								.foregroundStyle(.white)
								.frame(width: PlayerConstants.remoteButtonSmall, height: PlayerConstants.remoteButtonSmall)
								.contentShape(Rectangle())
						}
						.accessibilityLabel(prompt.cancel)
					}
					PlayerListNameField(text: $text, placeholder: prompt.placeholder, accent: accent) { onSubmit(text) }
						.padding(.horizontal, PlayerConstants.listFieldPaddingX)
						.padding(.vertical, PlayerConstants.listFieldPaddingY)
						.background(
							remoteColor(PlayerConstants.listFieldColor), in: RoundedRectangle(cornerRadius: PlayerConstants.listFieldRadius)
						)
					if let error = prompt.error { Text(error).font(.system(size: textSize)).foregroundStyle(.red) }
					confirm.id(Self.confirmId)
				}
				.padding(.horizontal, PlayerConstants.listSideMargin)
				.padding(.top, PlayerConstants.listHeaderTop)
				.padding(.bottom, PlayerConstants.listHeaderBottom)
			}
			.onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidChangeFrameNotification)) { _ in
				withAnimation { proxy.scrollTo(Self.confirmId, anchor: .bottom) }
			}
			.onChange(of: prompt.error) { error in
				guard let error else { return }
				UIAccessibility.post(notification: .announcement, argument: error)
				// Once the sentence has pushed the button down.
				DispatchQueue.main.async { withAnimation { proxy.scrollTo(Self.confirmId, anchor: .bottom) } }
			}
		}
	}

	private var confirm: some View {
		let ready = canSubmit(text)
		return Button {
			onSubmit(text)
		} label: {
			ZStack {
				if prompt.busy != nil {
					ProgressView().tint(.white)
				} else {
					Text(prompt.confirm)
						.font(.system(size: titleSize, weight: .semibold))
						.foregroundStyle(ready ? .black : .white.opacity(PlayerConstants.listDisabledOpacity))
				}
			}
			.frame(maxWidth: .infinity, minHeight: PlayerConstants.listButtonHeight)
			.background(
				ready ? accent : .white.opacity(PlayerConstants.listFillOpacity),
				in: RoundedRectangle(cornerRadius: PlayerConstants.listFieldRadius)
			)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.disabled(!ready)
		.accessibilityLabel(prompt.confirm)
		.accessibilityValue(prompt.busy ?? "")
	}
}

/// UIKit's field: SwiftUI's selects its text only from iOS 18. It opens the keyboard with all of its text selected.
private struct PlayerListNameField: UIViewRepresentable {
	@Binding var text: String
	let placeholder: String
	let accent: Color
	let onReturn: () -> Void

	func makeCoordinator() -> Coordinator { Coordinator(self) }

	func makeUIView(context: Context) -> UITextField {
		let field = OpeningTextField()
		field.text = text
		field.textColor = .white
		field.font = UIFontMetrics(forTextStyle: .callout).scaledFont(for: .systemFont(ofSize: PlayerConstants.listTitleSize))
		field.adjustsFontForContentSizeCategory = true
		field.returnKeyType = .done
		// A press on the button would take the keyboard's correction, not the name on screen.
		field.autocorrectionType = .no
		field.accessibilityLabel = placeholder
		field.attributedPlaceholder = NSAttributedString(
			string: placeholder, attributes: [.foregroundColor: UIColor(remoteColor(PlayerConstants.listPlaceholderColor))]
		)
		field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
		field.setContentHuggingPriority(.required, for: .vertical)
		field.delegate = context.coordinator
		field.addTarget(context.coordinator, action: #selector(Coordinator.changed), for: .editingChanged)
		return field
	}

	func updateUIView(_ field: UITextField, context: Context) {
		context.coordinator.parent = self
		field.tintColor = UIColor(accent)
	}

	final class Coordinator: NSObject, UITextFieldDelegate {
		var parent: PlayerListNameField

		init(_ parent: PlayerListNameField) { self.parent = parent }

		@objc func changed(_ field: UITextField) { parent.text = field.text ?? "" }

		func textFieldShouldReturn(_ field: UITextField) -> Bool {
			parent.onReturn()
			return false
		}
	}

	private final class OpeningTextField: UITextField {
		private var opened = false

		override func didMoveToWindow() {
			super.didMoveToWindow()
			guard window != nil, !opened else { return }
			opened = true
			// Once the sheet has taken it in: asked for here, the focus is refused.
			DispatchQueue.main.async { [weak self] in
				self?.becomeFirstResponder()
				self?.selectAll(nil)
			}
		}
	}
}
#endif
