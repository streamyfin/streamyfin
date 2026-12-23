/// Which Live Activity a new download takes over, if any.
///
/// An activity that ended stays in ActivityKit's list for as long as its last state is on the
/// Lock Screen, and an update sent to it shows nothing: a download that started in those seconds
/// had no activity at all.
enum DownloadActivityReuse {
  struct Candidate {
    let id: String
    let isLive: Bool
  }

  /// - Parameters:
  ///   - current: the activity in use, the first choice.
  ///   - ending: those asked to end. It is not immediate, and they are live until then.
  static func pick(from candidates: [Candidate], current: String?, ending: Set<String>) -> String? {
    let live = candidates.filter { $0.isLive && !ending.contains($0.id) }
    return (live.first { $0.id == current } ?? live.first)?.id
  }
}
