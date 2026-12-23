#if os(iOS)
import UIKit

/**
 Holds an iPad's tabs at the bottom of the window, for all the
 `TabBarPlacementView`s of one tab bar controller.

 iPadOS 18 moved them to the top, except in a compact window: the controller is
 told it is in one, and each of its pages that it is not, so they keep their
 columns. From iPadOS 26 the tabs are a capsule, and the bar gives up `reserve`
 at the end of the line. Before iPadOS 18 they are at the bottom already.
 */
@MainActor
final class TabBarPlacement {
  static let shared = TabBarPlacement()

  var reserve: Double = 0 {
    didSet { if reserve != oldValue { place() } }
  }

  private let views = NSHashTable<UIView>.weakObjects()
  private weak var tabs: UITabBarController?
  private var frameObservers: [NSKeyValueObservation] = []
  private weak var window: UIWindow?
  /// A `UITraitChangeRegistration`, which iOS 16 does not have.
  private var sizeClassObserver: NSObjectProtocol?
  private var placing = false

  func add(_ view: UIView, under found: UITabBarController) {
    views.add(view)
    if found !== tabs {
      release()
      tabs = found
    }
    // At each view, not once: a tab can be added later.
    holdAtBottom()
    observe()
    place()
  }

  func remove(_ view: UIView) {
    views.remove(view)
    if views.allObjects.isEmpty { release() }
  }

  private func holdAtBottom() {
    guard #available(iOS 18.0, *), let tabs, let window = tabs.view.window else { return }
    if !tabs.traitOverrides.contains(UITraitHorizontalSizeClass.self) {
      tabs.traitOverrides.horizontalSizeClass = .compact
    }
    // The window's own, not always regular: a narrow window is a compact one for its pages too.
    let sizeClass = window.traitCollection.horizontalSizeClass
    for page in tabs.viewControllers ?? []
    where !page.traitOverrides.contains(UITraitHorizontalSizeClass.self)
      || page.traitOverrides.horizontalSizeClass != sizeClass {
      page.traitOverrides.horizontalSizeClass = sizeClass
    }
  }

  private func observe() {
    guard #available(iOS 18.0, *), let tabs, let window = tabs.view.window else { return }
    if window !== self.window {
      stopObservingSizeClass()
      self.window = window
      sizeClassObserver = window.registerForTraitChanges([UITraitHorizontalSizeClass.self]) {
        [weak self] (_: UIWindow, _) in
        self?.holdAtBottom()
      }
    }
    guard #available(iOS 26.0, *), frameObservers.isEmpty else { return }
    // The system gives the bar all of the width again at each change of size.
    let layer = tabs.tabBar.layer
    frameObservers = [
      layer.observe(\.bounds) { [weak self] _, _ in MainActor.assumeIsolated { self?.place() } },
      layer.observe(\.position) { [weak self] _, _ in MainActor.assumeIsolated { self?.place() } },
    ]
  }

  private func place() {
    guard #available(iOS 26.0, *), !placing, let tabs, let window = tabs.view.window else { return }
    let bar = tabs.tabBar
    let view = tabs.view.bounds.width
    let width = TabBarPlacementRule.barWidth(view: view, window: window.bounds.width, reserve: reserve)
    let x = TabBarPlacementRule.barX(
      view: view, width: width,
      rightToLeft: tabs.view.effectiveUserInterfaceLayoutDirection == .rightToLeft
    )
    guard abs(bar.frame.width - width) > 0.5 || abs(bar.frame.minX - x) > 0.5 else { return }
    // Setting the frame calls the observers back.
    placing = true
    bar.frame = CGRect(x: x, y: bar.frame.minY, width: width, height: bar.frame.height)
    placing = false
  }

  /// The tabs as the system has them.
  private func release() {
    frameObservers = []
    stopObservingSizeClass()
    guard let tabs else { return }
    self.tabs = nil
    guard #available(iOS 18.0, *) else { return }
    for controller in [tabs] + (tabs.viewControllers ?? [])
    where controller.traitOverrides.contains(UITraitHorizontalSizeClass.self) {
      controller.traitOverrides.remove(UITraitHorizontalSizeClass.self)
    }
    let bar = tabs.tabBar
    bar.frame = CGRect(x: 0, y: bar.frame.minY, width: tabs.view.bounds.width, height: bar.frame.height)
    tabs.view.setNeedsLayout()
  }

  private func stopObservingSizeClass() {
    if #available(iOS 17.0, *), let observer = sizeClassObserver as? UITraitChangeRegistration {
      window?.unregisterForTraitChanges(observer)
    }
    sizeClassObserver = nil
    window = nil
  }
}
#endif
