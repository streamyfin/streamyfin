import CryptoKit
import Foundation

/// What iOS needs to resume a transfer at the byte it stopped at, one encrypted file per title.
///
/// The system writes the whole request in there, the user's proxy credentials in clear, and gives
/// no way to take them out. Hence a key that never leaves the device, no backup, no use after seven
/// days, and nothing left once the title is there or given up. Whatever cannot be read back is a
/// title that starts over, never an error.
struct ResumeDataStore {
  private static let maxAge: TimeInterval = 7 * 24 * 60 * 60

  private let directory: URL
  private let key: () -> SymmetricKey?

  init(directory: URL, key: @escaping () -> SymmetricKey?) {
    self.directory = directory
    self.key = key
  }

  /// - Parameter title: what tells one download from another, the same after an app update.
  /// - Returns: whether the title can resume from it.
  func save(_ data: Data, for title: String) -> Bool {
    let file = self.file(for: title)
    do {
      guard let key = key(),
        let sealed = try AES.GCM.seal(data, using: key, authenticating: Data(title.utf8)).combined
      else {
        delete(for: title)
        return false
      }
      // iOS relaunches the app on a locked phone, so the file has to stay readable there.
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      var excluded = directory
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      // A directory that would end up in a backup gets no file.
      try excluded.setResourceValues(values)
      try sealed.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return true
    } catch {
      delete(for: title)
      return false
    }
  }

  /// Deletes the file as it reads it: used twice, the same data can give a damaged file that
  /// reports itself as complete.
  func take(for title: String) -> Data? {
    sweep(now: Date())
    let file = self.file(for: title)
    defer { try? FileManager.default.removeItem(at: file) }
    guard let sealed = try? Data(contentsOf: file), let key = key(),
      let box = try? AES.GCM.SealedBox(combined: sealed)
    else { return nil }
    return try? AES.GCM.open(box, using: key, authenticating: Data(title.utf8))
  }

  func delete(for title: String) {
    try? FileManager.default.removeItem(at: file(for: title))
  }

  func deleteAll() {
    try? FileManager.default.removeItem(at: directory)
  }

  /// Deletes what nobody came back for. A paused title is in no native list, so its age is all
  /// there is to go by.
  func sweep(now: Date) {
    let files = try? FileManager.default.contentsOfDirectory(
      at: directory, includingPropertiesForKeys: [.contentModificationDateKey])
    for file in files ?? [] {
      let modified = try? file.resourceValues(forKeys: [.contentModificationDateKey])
        .contentModificationDate
      if let modified, now.timeIntervalSince(modified) <= Self.maxAge { continue }
      try? FileManager.default.removeItem(at: file)
    }
  }

  /// Where the system would resume from. 0 when it does not say.
  static func keptBytes(in data: Data) -> Int64 {
    guard let archive = try? NSKeyedUnarchiver(forReadingFrom: data) else { return 0 }
    archive.requiresSecureCoding = false
    defer { archive.finishDecoding() }
    // Not the usual root key: the system names it after the constant itself.
    let content = archive.decodeObject(forKey: "NSKeyedArchiveRootObjectKey") as? [String: Any]
    return (content?["NSURLSessionResumeBytesReceived"] as? NSNumber)?.int64Value ?? 0
  }

  private func file(for title: String) -> URL {
    let digest = SHA256.hash(data: Data(title.utf8))
    return directory.appendingPathComponent(digest.map { String(format: "%02x", $0) }.joined())
  }
}
