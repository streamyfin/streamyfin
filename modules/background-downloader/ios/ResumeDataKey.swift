import CryptoKit
import Foundation
import Security

/// The Keychain key that encrypts resume data (ResumeDataStore.swift).
enum ResumeDataKey {
  private static let item: [CFString: Any] = [
    kSecClass: kSecClassGenericPassword,
    kSecAttrService: "com.fredrikburmester.streamyfin.backgrounddownloader",
    kSecAttrAccount: "resume-data-key",
  ]

  /// Nil when the Keychain cannot be used, which callers treat as a title that starts over.
  static func current() -> SymmetricKey? {
    var query = item
    query[kSecReturnData] = true
    var found: CFTypeRef?
    switch SecItemCopyMatching(query as CFDictionary, &found) {
    case errSecSuccess: return (found as? Data).map(SymmetricKey.init(data:))
    case errSecItemNotFound: return create()
    // Locked since the phone started: the key is there, and a new one would not replace it.
    default: return nil
    }
  }

  private static func create() -> SymmetricKey? {
    let key = SymmetricKey(size: .bits256)
    var attributes = item
    // Given here because an item keeps what it was created with. A download ends and the next one
    // starts with the phone locked, so the default, readable only when unlocked, would not do.
    attributes[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    attributes[kSecValueData] = key.withUnsafeBytes { Data($0) }
    return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess ? key : nil
  }
}
