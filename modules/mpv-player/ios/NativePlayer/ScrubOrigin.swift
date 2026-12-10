/// The item a drag on the progress bar started on. A remote target plays on through the drag and can move
/// to its next item before the release: the position dragged to belongs to the first one, so it seeks
/// nothing. An item unknown at either end (a local engine, a target still loading) is no move.
/// Android: PlayerViewModel.scrubbedSameItem.
struct ScrubOrigin {
	let itemId: String?

	/// Where the release seeks, nil once the target is on another item.
	func seekTarget(_ position: Double, currentItemId: String?) -> Double? {
		guard let itemId, let currentItemId, currentItemId != itemId else { return position }
		return nil
	}
}
