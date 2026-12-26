import ExpoModulesCore
import UIKit

/**
 A module of its own in this pod, so that JavaScript can tell a build that has
 the view from one that does not.
 */
public class TabBarPlacementModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TabBarPlacement")

    // A Mac runs the iPad's app, and says it is an iPad.
    Constant("onMac") { () -> Bool in
      ProcessInfo.processInfo.isMacCatalystApp || ProcessInfo.processInfo.isiOSAppOnMac
    }

    View(TabBarPlacementView.self) {
      Events("onLabelsFit")

      Prop("reserve") { (view: TabBarPlacementView, reserve: Double) in
        view.reserve = reserve
      }
    }
  }
}

/**
 Hands the tab bar controller it is under to `TabBarPlacement`. One is in each
 tab, so the placement comes back by itself when the tabs mount again, and it
 is never the development launcher's own tabs that are found.
 */
public final class TabBarPlacementView: ExpoView {
  let onLabelsFit = EventDispatcher()

  /// What the bar leaves free at the end of the line.
  var reserve: Double = 0 {
    didSet {
      #if os(iOS)
      TabBarPlacement.shared.reserve = reserve
      #endif
    }
  }

  #if os(iOS)
  public override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil, let tabs = tabBarController() else { return }
    TabBarPlacement.shared.add(self, under: tabs)
  }

  // Leaving the window is not enough: iOS takes the tabs not on screen out of it.
  public override func didMoveToSuperview() {
    super.didMoveToSuperview()
    if superview == nil { TabBarPlacement.shared.remove(self) }
  }

  private func tabBarController() -> UITabBarController? {
    var responder = next
    while let current = responder {
      if let tabs = current as? UITabBarController { return tabs }
      responder = current.next
    }
    return nil
  }
  #endif
}
