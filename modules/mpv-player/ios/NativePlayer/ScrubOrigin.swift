/// The item a drag on the progress bar started on. A remote target plays on through the drag and can move
/// to its next item before the release: the position dragged to belongs to the first one, so it seeks
/// nothing and the bar goes back to where the target is. An item unknown at either end (a local engine, a
/// target still loading) is no move. Android: PlayerViewModel.releaseScrub.
struct ScrubOrigin {
	enum Release: Equatable {
		/// Seek the target to the position dragged to.
		case seek(Double)
		/// No seek: the bar shows the target's own position.
		case show(Double)
	}

	let itemId: String?

	func release(_ dragged: Double, currentItemId: String?, targetPosition: Double) -> Release {
		guard let itemId, let currentItemId, currentItemId != itemId else { return .seek(dragged) }
		return .show(targetPosition)
	}
}
