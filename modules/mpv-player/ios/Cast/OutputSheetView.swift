#if os(iOS) && !targetEnvironment(macCatalyst)
import AVKit
import SwiftUI

// The output sheet's drawing: it follows the controller's state and hands every tap back to it. The same
// sheet as OutputSheet.kt.

private let accent = castConnectedTint
private let accentText = accentTextTint
private let sheetColor = Color(red: 28 / 255, green: 28 / 255, blue: 30 / 255)
private let rowColor = Color.white.opacity(0.05)
private let selectedRowColor = Color.white.opacity(0.12)
private let captionColor = Color.white.opacity(0.6)
private let failureColor = Color(red: 1, green: 105 / 255, blue: 97 / 255)
/// The line over the AirPlay button, and the button's outline.
private let dividerColor = Color.white.opacity(0.1)
private let airPlayOutline = Color.white.opacity(0.3)
/// The AirPlay button's least height: the system's minimum tap target.
private let airPlayButtonHeight: CGFloat = 44

/// Side by side at the usual text sizes; one above the other at the accessibility ones, where a row has no
/// width left for its texts.
private func rowLayout(_ size: DynamicTypeSize, spacing: CGFloat) -> AnyLayout {
  size.isAccessibilitySize
    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: spacing))
}

private func nameLines(_ size: DynamicTypeSize) -> Int {
  size.isAccessibilitySize ? 4 : 2
}

/// The controller's state for SwiftUI.
final class OutputSheetStore: ObservableObject {
  @Published private(set) var state: OutputSheetState

  init(controller: OutputSheetController) {
    state = controller.state
    controller.onState = { [weak self] in self?.state = $0 }
  }
}

struct OutputSheetView: View {
  @ObservedObject var store: OutputSheetStore
  let strings: OutputPickerStrings
  let controller: OutputSheetController
  /// The height the sheet's content takes at the width it is drawn at, list or panel and the AirPlay button: the
  /// compact sheet's detent.
  var onContentHeight: (CGFloat) -> Void = { _ in }
  @State private var scrolledHeight: CGFloat = 0
  @State private var airPlayHeight: CGFloat = 0
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    VStack(spacing: 0) {
      ScrollView {
        VStack(spacing: 0) {
          VStack(alignment: .leading, spacing: isConnected ? RemoteTargetConstants.connectedRowGap : 10) {
            switch store.state {
            case let .list(rows):
              OutputListView(rows: rows, strings: strings, controller: controller)
            case let .connected(panel):
              ConnectedPanelView(panel: panel, strings: strings, controller: controller)
            }
          }
          .padding(.horizontal, 20)
          .padding(.vertical, 16)
          .padding(.top, isConnected ? RemoteTargetConstants.connectedTopExtra : 0)
          .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { height in
            scrolledHeight = height
            onContentHeight(height + (airPlayRow == nil ? 0 : airPlayHeight))
          }
          // At the accessibility sizes the button and its caption, pinned, take the receivers' height until none is
          // left to pick: there they come after the receivers, and scroll with them.
          if typeSize.isAccessibilitySize {
            airPlayFooter
          }
        }
      }
      // Still while it fits, which it does but for a long list.
      .scrollBounceBehavior(.basedOnSize)
      // The one button at the bottom, under the receivers however many there are.
      if !typeSize.isAccessibilitySize {
        airPlayFooter
      }
    }
    // A popover and a sheet on a phone on its side take the ideal width; an upright sheet, the window's.
    .frame(idealWidth: RemoteTargetConstants.popoverWidth, maxWidth: .infinity)
    .background(sheetColor.ignoresSafeArea())
    .foregroundStyle(.white)
    .preferredColorScheme(.dark)
  }

  private var isConnected: Bool {
    if case .connected = store.state { return true } else { return false }
  }

  @ViewBuilder private var airPlayFooter: some View {
    if case let .airPlay(activeRoute) = airPlayRow {
      AirPlayButton(activeRoute: activeRoute, strings: strings)
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .overlay(alignment: .top) { Rectangle().fill(dividerColor).frame(height: 1) }
        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { height in
          airPlayHeight = height
          onContentHeight(scrolledHeight + height)
        }
    }
  }

  /// The list's AirPlay row, drawn as the bottom button; the connected panel has none.
  private var airPlayRow: OutputRow? {
    guard case let .list(rows) = store.state else { return nil }
    return rows.first { if case .airPlay = $0 { return true } else { return false } }
  }
}

private struct OutputListView: View {
  let rows: [OutputRow]
  let strings: OutputPickerStrings
  let controller: OutputSheetController

  var body: some View {
    Text(strings.get("title"))
      .font(.title3.weight(.bold))
      .padding(.bottom, 6)
      .accessibilityAddTraits(.isHeader)
    // Keyed: a press stays with its receiver when discovery sorts another one before it.
    ForEach(rows, id: \.key) { row in
      switch row {
      case let .thisDevice(kind, playing, continueHere):
        SheetRow(
          icon: kind == .tablet ? "ipad" : "iphone",
          title: strings.get(kind == .tablet ? "thisTablet" : "thisPhone"),
          caption: continueHere ? strings.get("continueHere") : playing.map { _ in strings.get("playing") },
          action: { controller.tap(row) }
        )
      case let .device(_, name, videoOut, status):
        DeviceRowView(
          row: row, name: name, icon: videoOut ? "tv" : "hifispeaker", idleCaption: strings.get("castCaption"),
          connectedCaption: strings.get("connected"), status: status, strings: strings, controller: controller
        )
      case let .playOnDevice(_, name, client, status):
        DeviceRowView(
          row: row, name: name, icon: RemoteTarget.playOnSymbol, idleCaption: client ?? "Jellyfin",
          connectedCaption: strings.get("connectedPlayOn"), status: status, strings: strings, controller: controller
        )
      case .airPlay:
        // Drawn as the sheet's bottom button.
        EmptyView()
      case let .status(status):
        StatusRowView(row: row, status: status, strings: strings, controller: controller)
      }
    }
  }
}

private struct DeviceRowView: View {
  let row: OutputRow
  let name: String
  let icon: String
  let idleCaption: String
  let connectedCaption: String
  let status: DeviceStatus
  let strings: OutputPickerStrings
  let controller: OutputSheetController

  var body: some View {
    SheetRow(
      icon: icon,
      title: name,
      caption: caption,
      captionStyle: isFailed ? failureColor : captionColor,
      selected: status == .connected,
      action: { controller.tap(row) }
    ) {
      switch status {
      case .connecting:
        ProgressView().tint(.white)
        Button(strings.get("cancel")) { controller.cancel() }
          .foregroundStyle(accentText)
      case .connected:
        Image(systemName: "checkmark").foregroundStyle(accentText)
      default:
        EmptyView()
      }
    }
    // Cancel is a button inside the row's own, which VoiceOver reads as one element: the row offers it as an action.
    .modifier(CancelAction(label: status == .connecting ? strings.get("cancel") : nil, cancel: controller.cancel))
  }

  private var isFailed: Bool {
    if case .failed = status { return true }
    return false
  }

  private var caption: String {
    switch status {
    case .idle: return idleCaption
    case .connecting: return strings.get("connecting")
    case .connected: return connectedCaption
    case let .failed(cause): return strings.cause(cause)
    }
  }
}

private struct StatusRowView: View {
  let row: OutputRow
  let status: SheetStatus
  let strings: OutputPickerStrings
  let controller: OutputSheetController

  var body: some View {
    HStack(spacing: 12) {
      if status == .searching {
        ProgressView().tint(captionColor)
      }
      Text(strings.get(key))
        .font(.subheadline)
        .foregroundStyle(captionColor)
        .frame(maxWidth: .infinity, alignment: .leading)
      if status == .playServicesMissing || status == .playServicesUpdate {
        Button(strings.get("playServicesAction")) { controller.tap(row) }
          .foregroundStyle(accentText)
      }
    }
    .padding(.horizontal, 4)
    .padding(.vertical, 10)
  }

  private var key: String {
    switch status {
    case .searching: return "searching"
    case .noDevices: return "noDevices"
    case .playServicesMissing: return "playServicesMissing"
    case .playServicesUpdate: return "playServicesUpdate"
    }
  }
}

private struct ConnectedPanelView: View {
  let panel: ConnectedPanel
  let strings: OutputPickerStrings
  let controller: OutputSheetController
  @Environment(\.dynamicTypeSize) private var typeSize

  private var icon: String {
    panel.playOn ? RemoteTarget.playOnSymbol : panel.videoOut ? "tv" : "hifispeaker"
  }

  var body: some View {
    let header = rowLayout(typeSize, spacing: 14)
    header {
      Image(systemName: icon)
        .font(.title2)
        .foregroundStyle(accent)
        .frame(width: 32)
        // The line under the name says what it is: VoiceOver would read the symbol's own name.
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(panel.target.name)
          .font(.title3.weight(.bold))
          .lineLimit(nameLines(typeSize))
        Text(strings.get(panel.reconnecting ? "reconnecting" : panel.playOn ? "connectedPlayOn" : "connected"))
          .font(.footnote)
          .foregroundStyle(captionColor)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Button(strings.get("change")) { controller.change() }
        .foregroundStyle(panel.canChange ? accentText : captionColor)
        .disabled(!panel.canChange)
        .fixedSize()
    }
    // The rows' gap and what the header adds to it make the header gap.
    .padding(.bottom, RemoteTargetConstants.connectedHeaderGap - RemoteTargetConstants.connectedRowGap)
    if panel.showsVolume {
      VolumeRowView(panel: panel, strings: strings, controller: controller)
    }
    if panel.canHandOff {
      SheetRow(
        icon: icon, title: strings.playOn(panel.target.name), caption: nil,
        action: { controller.handOff() }
      )
    }
    if panel.canStop {
      SheetRow(
        icon: "appletvremote.gen4.fill", title: strings.get("remote"), caption: panel.receiverTitle,
        action: { controller.remote() }
      )
    }
    if panel.offersPad {
      SheetRow(icon: "dpad", title: strings.get("remotePad"), caption: nil, action: { controller.pad() })
    }
    // A Cast receiver has one end action; a Jellyfin device can also be left playing, and with nothing playing it is
    // only left.
    if panel.canStop || !panel.playOn {
      SheetRow(
        icon: panel.canStop ? "stop.fill" : "xmark",
        title: strings.get(panel.canStop ? "stopPlayback" : "disconnect"),
        caption: nil,
        action: { controller.stop() }
      )
    }
    if panel.playOn {
      SheetRow(icon: "xmark", title: strings.get("disconnect"), caption: nil, action: { controller.disconnect() })
    }
  }
}

private struct VolumeRowView: View {
  let panel: ConnectedPanel
  let strings: OutputPickerStrings
  let controller: OutputSheetController
  @State private var dragged: Double?

  var body: some View {
    let level = panel.volume ?? 0
    HStack(spacing: 12) {
      Button {
        controller.toggleMute()
      } label: {
        Image(systemName: panel.muted ? "speaker.slash.fill" : "speaker.wave.2.fill")
          .frame(width: 28, height: 28)
      }
      .disabled(!panel.canMute)
      .accessibilityLabel(strings.get(panel.muted ? "unmute" : "mute"))
      Slider(
        value: Binding(
          get: { level },
          set: { value in
            dragged = value
            controller.dragVolume(value)
          }
        ),
        in: 0...1
      ) { editing in
        if !editing, let value = dragged {
          controller.releaseVolume(value)
          dragged = nil
        }
      }
      .tint(accent)
      .disabled(!panel.canSetVolume)
      .accessibilityLabel(strings.get("volume"))
      // Wide enough for "100" at the default size, so the slider holds still while it moves.
      Text("\(Int((level * 100).rounded()))")
        .font(.subheadline.monospacedDigit())
        .frame(minWidth: 36, alignment: .trailing)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(RoundedRectangle(cornerRadius: 10).fill(rowColor))
  }
}

private struct SheetRow<Trailing: View>: View {
  let icon: String
  let title: String
  let caption: String?
  var captionStyle = captionColor
  var selected = false
  var action: (() -> Void)?
  @ViewBuilder var trailing: () -> Trailing
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    if let action {
      Button(action: action) { content }
        .buttonStyle(.plain)
    } else {
      content
    }
  }

  private var content: some View {
    let layout = rowLayout(typeSize, spacing: 14)
    return layout {
      Image(systemName: icon)
        .font(.title3)
        .frame(width: 28)
      VStack(alignment: .leading, spacing: 2) {
        Text(title)
          .font(.body.weight(.medium))
          .lineLimit(nameLines(typeSize))
        if let caption {
          Text(caption)
            .font(.footnote)
            .foregroundStyle(captionStyle)
            .lineLimit(nameLines(typeSize))
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: 8) { trailing() }
        .fixedSize()
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .background(RoundedRectangle(cornerRadius: 10).fill(selected ? selectedRowColor : rowColor))
    .contentShape(RoundedRectangle(cornerRadius: 10))
  }
}

private struct CancelAction: ViewModifier {
  let label: String?
  let cancel: () -> Void

  @ViewBuilder
  func body(content: Content) -> some View {
    if let label {
      content.accessibilityAction(named: Text(label), cancel)
    } else {
      content
    }
  }
}

extension SheetRow where Trailing == EmptyView {
  init(
    icon: String, title: String, caption: String?, captionStyle: Color = captionColor, selected: Bool = false,
    action: (() -> Void)? = nil
  ) {
    self.init(
      icon: icon, title: title, caption: caption, captionStyle: captionStyle, selected: selected, action: action,
      trailing: { EmptyView() }
    )
  }
}

/// AirPlay at the bottom of the list, with the route in use when there is one. The system picker's own button takes the
/// tap: AirPlay routes are not listed by any API.
private struct AirPlayButton: View {
  let activeRoute: String?
  let strings: OutputPickerStrings
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    VStack(spacing: 8) {
      // AirPlay carries a video's sound alone: the video draws into a layer it cannot send (#2657).
      // Music goes there whole, so the sound icon fits both.
      HStack(spacing: 8) {
        Image(systemName: "airplayaudio")
        Text(strings.get("airPlay"))
          .font(.body.weight(.medium))
        if let activeRoute {
          Text(activeRoute)
            .font(.footnote)
            .foregroundStyle(accentText)
        }
      }
      .lineLimit(nameLines(typeSize))
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity, minHeight: airPlayButtonHeight)
      .overlay(Capsule().stroke(airPlayOutline, lineWidth: 1))
      .overlay(AirPlayPickerButton())
      // An instruction, so whole at any text size; the route's name takes its place once one is picked.
      if activeRoute == nil {
        Text(strings.get("airPlayCaption"))
          .font(.footnote)
          .foregroundStyle(captionColor)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

/// The system AirPlay picker, over the AirPlay button: its own button answers the tap and lists the routes.
private struct AirPlayPickerButton: UIViewRepresentable {
  func makeUIView(context: Context) -> AVRoutePickerView {
    let picker = AVRoutePickerView()
    // Invisible: the button draws the icon and the texts.
    picker.tintColor = .clear
    picker.activeTintColor = .clear
    // AirPlay carries only sound here, so leave video device priority disabled.
    picker.prioritizesVideoDevices = false
    return picker
  }

  func updateUIView(_ uiView: AVRoutePickerView, context: Context) {}
}
#endif
