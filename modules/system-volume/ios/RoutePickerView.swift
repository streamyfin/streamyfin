import AVKit
import ExpoModulesCore

/**
 The system AirPlay picker: its own button lists the routes and switches the
 output, so nothing here touches the audio session.

 The app renders it on Mac Catalyst only, where the Cast module and its output
 sheet (which carries this picker on iOS) are not built. It compiles on iOS and
 tvOS as well, where `AVRoutePickerView` exists too.
 */
public final class RoutePickerView: ExpoView {
  let picker = AVRoutePickerView()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addSubview(picker)
  }

  // React Native sizes this view; the picker fills it.
  public override func layoutSubviews() {
    super.layoutSubviews()
    picker.frame = bounds
  }
}
