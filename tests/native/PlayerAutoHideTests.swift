import UIKit

/// NativePlayerSession's, which brings the whole player with it.
enum PlayerDismissReason: String { case closeButton, programmatic, playbackEnded, error }

final class MenuButton: UIButton {
  var presentsMenu = false
  override var isHeld: Bool { presentsMenu }
}

final class Screen: UIViewController {
  var overlay: UIViewController?
  override var presentedViewController: UIViewController? { overlay }
}

/// The native player's controls: they leave after 4 s, never while something is open or held, and the whole delay
/// starts over once it is closed. Issue #2982: a menu left open went away with the controls under it.
/// Every case runs on its own view model, all at once, against the real delay.
@main
enum PlayerAutoHideTests {
  static var failures: [String] = []
  static var players: [PlayerViewModel] = []

  static func expect(_ condition: Bool, _ message: String) {
    if !condition { failures.append(message) }
  }

  static func at(_ second: Double, _ action: @escaping () -> Void) {
    DispatchQueue.main.asyncAfter(deadline: .now() + second, execute: action)
  }

  /// Controls just shown over a playing video.
  static func playing(_ prepare: (PlayerViewModel) -> Void = { _ in }) -> PlayerViewModel {
    let player = PlayerViewModel()
    player.isVoiceOverRunning = { false }
    player.isPlaying = true
    player.isBuffering = false
    prepare(player)
    player.showControls()
    players.append(player)
    return player
  }

  static func shown(_ player: PlayerViewModel, at seconds: Double..., why: String) {
    for second in seconds { at(second) { expect(player.controlsVisible, "at \(second) s: \(why)") } }
  }

  static func hidden(_ player: PlayerViewModel, at second: Double, why: String) {
    at(second) { expect(!player.controlsVisible, "at \(second) s: \(why)") }
  }

  /// `open` at 2 s and `close` at 6 s: the delay of 4 s ends in between, and counts again in full from 6 s. Resumed
  /// where it stopped, it would end at 8 s. The rest is margin, for a busy machine.
  static func holds(
    _ what: String, on player: PlayerViewModel = playing(), open: @escaping () -> Void, close: @escaping () -> Void
  ) {
    at(2, open)
    shown(player, at: 5.4, why: "\(what) keeps the controls up")
    at(6, close)
    shown(player, at: 9, why: "the whole delay starts over after \(what)")
    hidden(player, at: 12, why: "the controls leave after \(what)")
  }

  static func main() {
    let alone = playing()
    shown(alone, at: 3, why: "nothing ends the delay early")
    hidden(alone, at: 6, why: "untouched controls leave on their own")

    let touched = playing()
    at(3) { touched.touchInteractionOccurred() }
    shown(touched, at: 6, why: "a touch gives the whole delay again")
    hidden(touched, at: 9, why: "the controls leave after the last touch")

    var menuOpen = false
    let underMenu = playing { $0.hasOpenOverlay = { menuOpen } }
    holds("an open menu", on: underMenu, open: { menuOpen = true }, close: { menuOpen = false })

    // Opened and closed within one delay, which a look at its end alone would miss.
    var quickMenuOpen = false
    let quickMenu = playing { $0.hasOpenOverlay = { quickMenuOpen } }
    at(2) { quickMenuOpen = true }
    at(3) { quickMenuOpen = false }
    shown(quickMenu, at: 6, why: "the delay starts over when the menu closes, not when it opened")
    hidden(quickMenu, at: 9, why: "the controls leave after a menu closed early")

    let volume = playing()
    holds(
      "a finger on the volume", on: volume,
      open: { volume.volumeController.isUserInteracting = true },
      close: { volume.volumeController.isUserInteracting = false })

    let brightness = playing()
    holds(
      "a finger on the brightness", on: brightness,
      open: { brightness.brightnessController.isUserInteracting = true },
      close: { brightness.brightnessController.isUserInteracting = false })

    let search = playing()
    holds(
      "the subtitle search", on: search,
      open: { search.showSubtitleSearch = true }, close: { search.showSubtitleSearch = false })

    let paused = playing()
    holds("a pause", on: paused, open: { paused.isPlaying = false }, close: { paused.isPlaying = true })

    var voiceOver = false
    let spoken = playing { $0.isVoiceOverRunning = { voiceOver } }
    holds("VoiceOver", on: spoken, open: { voiceOver = true }, close: { voiceOver = false })

    findsWhatIsOpen()

    RunLoop.main.run(until: Date().addingTimeInterval(12.3))
    failures.forEach { print("FAIL \($0)") }
    guard failures.isEmpty else { exit(1) }
    print("PlayerAutoHideTests passed")
  }

  /// The screen's own answer, which NativePlayerViewController gives the view model.
  static func findsWhatIsOpen() {
    let screen = Screen()
    let bar = UIView()
    let button = MenuButton()
    bar.addSubview(button)
    screen.view.addSubview(bar)
    expect(!screen.hasOpenOverlay, "a screen with a closed menu has nothing open")
    button.presentsMenu = true
    expect(screen.hasOpenOverlay, "iOS: the button of an open menu is held, however deep it sits")
    button.presentsMenu = false
    expect(!screen.hasOpenOverlay, "nothing is open once the menu is closed")

    screen.overlay = UIViewController()
    expect(screen.hasOpenOverlay, "a sheet, an alert or a tvOS menu is a presented controller")
    screen.overlay = nil

    let layer = Screen()
    screen.addChild(layer)
    layer.overlay = UIViewController()
    expect(screen.hasOpenOverlay, "one of the screen's layers presents it")
    layer.overlay = nil
    expect(!screen.hasOpenOverlay, "nothing is open once the layer's is closed")
  }
}
