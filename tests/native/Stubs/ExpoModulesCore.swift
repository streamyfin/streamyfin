@_exported import Foundation
@_exported import UIKit

// What the native player's records and view model take from Expo, so they build with swiftc alone.

public protocol Record { init() }

@propertyWrapper
public final class Field<Value> {
  public var wrappedValue: Value
  public init(wrappedValue: Value) { self.wrappedValue = wrappedValue }
  /// A field JS sends under another name.
  public init(wrappedValue: Value, _ name: String) { self.wrappedValue = wrappedValue }
}

extension Field where Value: ExpressibleByNilLiteral {
  public convenience init() { self.init(wrappedValue: nil) }
}

public enum SceneGeometry {
  public static func bounds() -> CGRect { .zero }
  public static func displayScale() -> CGFloat { 1 }
  public static func windowScene() -> UIWindowScene? { nil }
}
