#if os(iOS)
import UIKit

/**
 Holds an iPad's tabs at the bottom of the window, for all the
 `TabBarPlacementView`s of one tab bar controller.

 iPadOS 18 moved them to the top, except in a compact window: the controller is
 told it is in one, and each of its pages that it is not, so they keep their
 columns. From iPadOS 27 the bar gives up `reserve` at the end of the line.
 Before iPadOS 18 they are at the bottom already.

 iPadOS 26 must keep its bar as wide as the window: each layout there compares
 the bar's width with the width it wants, and asks for another layout when they
 differ. Shortened on every pass, the bar never came to rest and the app hung.
 iPadOS 27 compares the height alone.
 */
@MainActor
final class TabBarPlacement {
  static let shared = TabBarPlacement()

  var reserve: Double = 0 {
    didSet { if reserve != oldValue { place() } }
  }

  private let views = NSHashTable<TabBarPlacementView>.weakObjects()
  private weak var tabs: UITabBarController?
  private var frameObservers: [NSKeyValueObservation] = []
  private weak var window: UIWindow?
  /// A `UITraitChangeRegistration`, which iOS 16 does not have.
  private var sizeClassObserver: NSObjectProtocol?
  private var placing = false
  private var titleObservers: [NSKeyValueObservation] = []
  private var labelsCheck: DispatchWorkItem?
  private var labelsCut = false
  /// Long enough for JavaScript to fit the labels to a window that just changed: the capsule stays short at that
  /// width once a label is cut, so only a cut that lasts counts.
  private static let labelsSettleDelay = 0.5

  func add(_ view: TabBarPlacementView, under found: UITabBarController) {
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

  func remove(_ view: TabBarPlacementView) {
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
    // Its children: `viewControllers` is empty when the tabs were set as `UITab`s, as React Native Screens does.
    for page in tabs.children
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
    guard #available(iOS 27.0, *) else { return }
    // The labels change with the app's language and the window. At each view too: a tab can bring its own.
    titleObservers = (tabs.tabBar.items ?? []).map { item in
      item.observe(\.title) { [weak self] _, _ in MainActor.assumeIsolated { self?.titleChanged() } }
    }
    guard frameObservers.isEmpty else { return }
    // The system gives the bar all of the width again at each change of size.
    let layer = tabs.tabBar.layer
    frameObservers = [
      layer.observe(\.bounds) { [weak self] _, _ in MainActor.assumeIsolated { self?.place() } },
      layer.observe(\.position) { [weak self] _, _ in MainActor.assumeIsolated { self?.place() } },
    ]
  }

  private func place() {
    guard #available(iOS 27.0, *), !placing, let tabs, let window = tabs.view.window else { return }
    defer { checkLabels() }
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

  /// The system widens the label at once and leaves the capsule at the width of the last one, which cuts the word.
  private func titleChanged() {
    tabs?.tabBar.setNeedsLayout()
    checkLabels()
  }

  /// The number of spaces around the labels is worked out from measures: should the system change its own, a word
  /// would be cut, and JavaScript takes the spaces away.
  private func checkLabels() {
    labelsCheck?.cancel()
    let check = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.readLabels() } }
    labelsCheck = check
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.labelsSettleDelay, execute: check)
  }

  private func readLabels() {
    // Without a reserve the labels have no spaces: what the system does with them is its own affair.
    guard reserve > 0, let bar = tabs?.tabBar, bar.window != nil else {
      labelsCut = false
      return
    }
    bar.layoutIfNeeded()
    let labels = Self.labels(in: bar)
    // None: the system draws them another way now, and there is nothing to read.
    guard !labels.isEmpty else { return }
    let cut = labels.contains {
      TabBarPlacementRule.isCut(fits: $0.sizeThatFits(.zero).width, has: $0.bounds.width)
    }
    guard cut != labelsCut else { return }
    labelsCut = cut
    for view in views.allObjects { view.onLabelsFit(["cut": cut]) }
  }

  private static func labels(in view: UIView) -> [UILabel] {
    if let label = view as? UILabel {
      return label.text?.isEmpty == false && label.bounds.width > 0 ? [label] : []
    }
    return view.subviews.flatMap(labels(in:))
  }

  /// The tabs as the system has them.
  private func release() {
    labelsCheck?.cancel()
    labelsCut = false
    titleObservers = []
    frameObservers = []
    stopObservingSizeClass()
    guard let tabs else { return }
    self.tabs = nil
    guard #available(iOS 18.0, *) else { return }
    for controller in [tabs] + tabs.children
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
