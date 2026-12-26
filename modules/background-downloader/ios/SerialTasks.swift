/// Runs what it is given one after the other, in order. Tasks made on their own start in any order,
/// and the last thing said would then not be the last one shown.
///
/// For one queue or thread: it has no lock.
final class SerialTasks {
  private var last: Task<Void, Never>?

  @discardableResult
  func add(_ work: @escaping () async -> Void) -> Task<Void, Never> {
    let task = Task { [last] in
      await last?.value
      await work()
    }
    last = task
    return task
  }
}
