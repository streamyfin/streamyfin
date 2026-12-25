import Foundation

/// A pane of the panel (JS: AudioPlayerListTab).
struct PlayerListTab: Equatable, Identifiable {
	let id: String
	let title: String
}

/// One row of the list panel (JS: AudioPlayerListRow).
struct PlayerListRow: Equatable, Identifiable {
	let id: String
	let title: String
	let subtitle: String?
	let imageUrl: String?
	/// In the image's place, as `icon` is.
	let number: String?
	let icon: String?
	let trailing: String?
	/// Being worked on: a spinner on its right; the sentence is what VoiceOver says of it.
	let busy: String?
	/// A check on its right, in the spinner's place; the sentence is what VoiceOver says of it.
	let check: String?

	/// What the mark on its right says.
	var mark: String? { busy ?? check }
}

/// A first row that acts, above the rows (JS: AudioPlayerListAction).
struct PlayerListActionRow: Equatable {
	let id: String
	let title: String
	/// Where the bar is, on its right.
	let showsPosition: Bool
}

/// A name field in the rows' place (JS: AudioPlayerListPrompt).
struct PlayerListPrompt: Equatable {
	let title: String
	let value: String
	let placeholder: String
	let confirm: String
	let cancel: String
	let error: String?
	/// The request is on its way: the button waits; the sentence is what VoiceOver says of it.
	let busy: String?
}

/// A window of a list, as JS published it (AudioPlayerList).
struct PlayerList: Equatable {
	let id: String
	let title: String
	/// The panes this list is one of, in the title's place.
	let tabs: [PlayerListTab]
	let caption: String?
	let note: String?
	let emptyTitle: String?
	let emptyText: String
	let editable: Bool
	/// False: what is editable is removed, not moved.
	let reorder: Bool
	/// The current row draws where the bar is.
	let showsProgress: Bool
	let currentId: String?
	let currentLabel: String?
	let nextLabel: String?
	/// The first row's index in the whole list.
	let offset: Int
	let total: Int
	/// The first index the panel may show.
	let first: Int
	let rows: [PlayerListRow]
	let action: PlayerListActionRow?
	let prompt: PlayerListPrompt?
	let error: String?
}

/// What a gesture in the panel asks of JS.
enum PlayerListAction: Equatable {
	case open(list: String, around: Int?)
	case close(list: String)
	case play(list: String, id: String)
	/// Indexes in the whole list.
	case move(list: String, from: Int, to: Int)
	case remove(list: String, id: String)
	case submit(list: String, text: String)

	/// JS's AudioPlayerAction.
	var body: [String: Any] {
		switch self {
		case let .open(list, around):
			var body: [String: Any] = ["type": "listOpen", "list": list]
			if let around { body["around"] = around }
			return body
		case let .close(list): return ["type": "listClose", "list": list]
		case let .play(list, id): return ["type": "listPlay", "list": list, "id": id]
		case let .move(list, from, to): return ["type": "listMove", "list": list, "from": from, "to": to]
		case let .remove(list, id): return ["type": "listRemove", "list": list, "id": id]
		case let .submit(list, text): return ["type": "listSubmit", "list": list, "text": text]
		}
	}
}

/// What the list panel shows and what each gesture asks. JS owns the list: a gesture is a request, shown at once and
/// replaced by the list JS answers with. Pure. Twin: PlayerListPanelModel.kt.
struct PlayerListPanelModel: Equatable {
	private(set) var list: PlayerList?
	/// In the order a drag left on screen, until the answer replaces it.
	private(set) var rows: [PlayerListRow] = []
	/// Closed by hand: the list stays hidden until JS takes it away.
	private var closed = false
	/// The rows past an edge are asked for: once a window.
	private var asked = false

	/// A list is published and the user has not closed it.
	var isShown: Bool { list != nil && !closed }

	/// The name field to draw in the rows' place.
	var prompt: PlayerListPrompt? { list?.prompt }

	/// What VoiceOver is told when it changes: the failure, else the wait for a new playlist or the first row's mark.
	var announcement: String? { list?.error ?? prompt?.busy ?? list?.rows.lazy.compactMap(\.mark).first }

	func label(above row: PlayerListRow) -> String? {
		guard let list, let current = rows.firstIndex(where: { $0.id == list.currentId }) else { return nil }
		if row.id == list.currentId { return list.currentLabel }
		return rows.indices.contains(current + 1) && rows[current + 1].id == row.id ? list.nextLabel : nil
	}

	/// The current row stays where it is.
	func canMove(_ row: PlayerListRow) -> Bool { list?.reorder == true && canRemove(row) }

	func canRemove(_ row: PlayerListRow) -> Bool { list?.editable == true && row.id != list?.currentId }

	/// Next to a handle, a cross takes the row out; alone, a bin deletes it.
	var removesWithABin: Bool { list?.editable == true && list?.reorder == false }

	/// The TV's name says why its queue cannot be edited; a book's panes never could.
	var namesOutput: Bool { list?.editable == false && list?.tabs.isEmpty == true }

	func showsProgress(on row: PlayerListRow) -> Bool { list?.showsProgress == true && row.id == list?.currentId }

	/// The row the panel opens on, two before the current one; nil when that one is not in the window.
	func scrollTarget() -> String? {
		rows.firstIndex { $0.id == list?.currentId }.map { rows[max($0 - 2, 0)].id }
	}

	/// What JS published, nil once it has no list to show.
	mutating func apply(_ list: PlayerList?) {
		self.list = list
		rows = list?.rows ?? []
		asked = false
		if list == nil { closed = false }
	}

	mutating func close() -> PlayerListAction? {
		guard isShown, let list else { return nil }
		closed = true
		return .close(list: list.id)
	}

	/// `from` and `to` are indexes in `rows`, `to` the one the row ends at.
	mutating func move(from: Int, to: Int) -> PlayerListAction? {
		guard let list, from != to, rows.indices.contains(from), rows.indices.contains(to), canMove(rows[from]) else {
			return nil
		}
		// A list that starts on the current row has nothing above it.
		if to == 0, rows[0].id == list.currentId { return nil }
		let action = PlayerListAction.move(list: list.id, from: place(of: from, in: list), to: place(of: to, in: list))
		rows.insert(rows.remove(at: from), at: to)
		return action
	}

	/// Nobody answered a move: the row goes back.
	mutating func dropDraggedOrder() {
		rows = list?.rows ?? []
	}

	/// The row at `index` came on screen: near an edge of the window, the rows past it are asked for, around that row.
	mutating func edge(visible index: Int) -> PlayerListAction? {
		guard let list, !asked else { return nil }
		let above = index < PlayerConstants.listEdgeThreshold && list.offset > list.first
		let below = index >= rows.count - PlayerConstants.listEdgeThreshold && list.offset + rows.count < list.total
		guard above || below else { return nil }
		asked = true
		return .open(list: list.id, around: place(of: index, in: list))
	}

	/// The rows stay until JS publishes the pane's own. Once closed, nothing: the panel follows the drag that closes it,
	/// so a tab that drag began on is still under the finger, and its press lands after.
	func selectTab(_ id: String) -> PlayerListAction? {
		guard isShown, let list, id != list.id else { return nil }
		return .open(list: id, around: nil)
	}

	func pressAction() -> PlayerListAction? {
		guard let list, let action = list.action else { return nil }
		return .play(list: list.id, id: action.id)
	}

	func canSubmit(_ text: String) -> Bool {
		guard let prompt, prompt.busy == nil else { return false }
		return !trimmed(text).isEmpty
	}

	func submit(_ text: String) -> PlayerListAction? {
		guard let list, canSubmit(text) else { return nil }
		return .submit(list: list.id, text: trimmed(text))
	}

	/// Back from the name field to the rows, which JS publishes again.
	func leavePrompt() -> PlayerListAction? {
		guard let list, prompt != nil else { return nil }
		return .open(list: list.id, around: nil)
	}

	/// A row's index in the whole list, the one place that knows how a window stands in it.
	private func place(of index: Int, in list: PlayerList) -> Int { list.offset + index }

	private func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
}
