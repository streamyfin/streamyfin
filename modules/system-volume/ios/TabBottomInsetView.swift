import ExpoModulesCore
import UIKit

/**
 A module of its own in this pod, so that JavaScript can tell a build that has
 the view from one that does not.
 */
public class TabBottomInsetModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TabBottomInset")

    View(TabBottomInsetView.self) {
      Prop("inset") { (view: TabBottomInsetView, inset: Double) in
        view.inset = inset
      }
    }
  }
}

/**
 Raises the bottom safe area of the tab it is in to `inset`, for a bar that
 floats over the tab's pages.

 Half of the app's lists leave their bottom margin to iOS
 (`contentInsetAdjustmentBehavior`) and the others read it from
 `useSafeAreaInsets`. Both start from the view controller's safe area, so
 raising it there reaches every page, without any of them knowing the bar.
 */
public final class TabBottomInsetView: ExpoView {
  /// From the bottom edge of the window, the home indicator included.
  var inset: CGFloat = 0 {
    didSet { apply() }
  }

  private weak var raised: UIViewController?

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    apply()
  }

  public override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    apply()
  }

  // Leaving the window is not enough: iOS takes the tabs not on screen out of
  // it, and their pages would jump once they are back.
  public override func didMoveToSuperview() {
    super.didMoveToSuperview()
    if superview == nil { release() }
  }

  private func apply() {
    guard let window, let controller = nearestController() else { return }
    if raised !== controller { release() }
    raised = controller
    // The window's own inset, not the controller's: that one counts what is
    // added here.
    let added = max(0, inset - window.safeAreaInsets.bottom)
    guard controller.additionalSafeAreaInsets.bottom != added else { return }
    controller.additionalSafeAreaInsets.bottom = added
  }

  private func release() {
    raised?.additionalSafeAreaInsets.bottom = 0
    raised = nil
  }

  private func nearestController() -> UIViewController? {
    var responder = next
    while let current = responder {
      if let controller = current as? UIViewController { return controller }
      responder = current.next
    }
    return nil
  }
}
