import Foundation

/// Where an iPad's tab bar goes. No UIKit, so `scripts/ios/test-tab-bar-placement.sh` runs it alone.
enum TabBarPlacementRule {
  /// `view` is the tabs' own width, narrower than the window's once the page makes room for the panel:
  /// the bar is then short enough already.
  static func barWidth(view: Double, window: Double, reserve: Double) -> Double {
    max(0, min(view, window - reserve))
  }

  /// The free room is at the end of the line, where the mini player goes: React Native swaps left and right too.
  static func barX(view: Double, width: Double, rightToLeft: Bool) -> Double {
    rightToLeft ? view - width : 0
  }

  /// Half a point is a rounding, not a cut.
  static func isCut(fits: Double, has: Double) -> Bool {
    fits > has + 0.5
  }
}
