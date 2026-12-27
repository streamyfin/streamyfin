#if os(iOS)
import SwiftUI

/// What a Play On device takes beside what it plays, each part only when the device has it: the navigation pad, a text
/// typed where its cursor is, a message shown on it. A sheet like the audio screen's list, over the remote screen or
/// opened from the output sheet. Twin: RemoteControlsPanel.kt.
struct RemoteControlsPanel: View {
	let controls: RemoteControls
	/// Out of reach while the connection comes back, as the transport is.
	let enabled: Bool
	/// A text by its key, those of OutputPickerStrings.
	let str: (String) -> String
	let send: (PlayOnAction) -> Void
	// Dynamic Type: the heading grows as the list panel's does.
	@ScaledMetric(relativeTo: .title3) private var headingSize = CGFloat(PlayerConstants.listHeadingSize)

	private static let key = CGFloat(PlayerConstants.remoteButtonSmall)
	private static let gap: CGFloat = 12

	var body: some View {
		ScrollView {
			VStack(alignment: .leading, spacing: Self.gap) {
				Text(str("remotePad"))
					.font(.system(size: headingSize, weight: .bold))
					.accessibilityAddTraits(.isHeader)
				if controls.navigate { pad }
				if controls.text {
					RemoteSendField(label: str("remoteText"), sendLabel: str("remoteSend")) { send(.text($0)) }
				}
				if controls.message {
					RemoteSendField(label: str("remoteMessage"), sendLabel: str("remoteSend")) { send(.message($0)) }
				}
			}
			.foregroundStyle(.white)
			.padding(.horizontal, PlayerConstants.listSideMargin)
			.padding(.top, PlayerConstants.listHeaderTop)
			.padding(.bottom, PlayerConstants.listHeaderBottom)
			.disabled(!enabled)
			.opacity(enabled ? 1 : PlayerConstants.remoteInertOpacity)
		}
		.scrollBounceBehavior(.basedOnSize)
		.background(remoteColor(PlayerConstants.listSheetColor).ignoresSafeArea())
		.presentationDetents([.medium, .large])
		.presentationDragIndicator(.visible)
		.preferredColorScheme(.dark)
	}

	/// The arrows around select, and under them back, home and the context menu.
	private var pad: some View {
		VStack(spacing: Self.gap) {
			key("chevron.up", "remoteUp", .moveUp)
			HStack(spacing: Self.gap) {
				key("chevron.left", "remoteLeft", .moveLeft)
				key("circle.fill", "remoteSelect", .select)
				key("chevron.right", "remoteRight", .moveRight)
			}
			key("chevron.down", "remoteDown", .moveDown)
			HStack(spacing: Self.gap) {
				key("arrow.uturn.backward", "remoteBack", .back)
				key("house.fill", "remoteHome", .goHome)
				key("line.3.horizontal", "remoteMenu", .toggleContextMenu)
			}
			.padding(.top, Self.gap)
		}
		// A direction is a place on that screen: left stays on the left in every language.
		.environment(\.layoutDirection, .leftToRight)
		.frame(maxWidth: .infinity)
	}

	private func key(_ symbol: String, _ name: String, _ command: PlayOnCommand) -> some View {
		Button {
			send(.command(command))
		} label: {
			Image(systemName: symbol)
				.font(.system(size: 20, weight: .semibold))
				.frame(width: Self.key * 1.5, height: Self.key * 1.25)
				.background(Color.white.opacity(PlayerConstants.listFillOpacity), in: RoundedRectangle(cornerRadius: 10))
				.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.accessibilityLabel(str(name))
	}
}

/// A field and its send button: sent by the button or the keyboard's Send, then empty again.
private struct RemoteSendField: View {
	let label: String
	let sendLabel: String
	let action: (String) -> Void
	@State private var text = ""

	var body: some View {
		HStack(spacing: 8) {
			TextField(label, text: $text)
				.submitLabel(.send)
				.onSubmit(submit)
				.padding(.horizontal, 12)
				.frame(minHeight: PlayerConstants.remoteButtonSmall)
				.background(Color.white.opacity(PlayerConstants.listFillOpacity), in: RoundedRectangle(cornerRadius: 10))
				.accessibilityLabel(label)
			Button(action: submit) {
				// Inside the label, so the whole square takes the tap.
				Text(sendLabel)
					.font(.subheadline.weight(.semibold))
					.frame(minWidth: PlayerConstants.remoteButtonSmall, minHeight: PlayerConstants.remoteButtonSmall)
					.contentShape(Rectangle())
			}
				.buttonStyle(.plain)
				.disabled(text.isEmpty)
				// The panel's white would hide that it has nothing to send.
				.opacity(text.isEmpty ? PlayerConstants.remoteInertOpacity : 1)
				// Two fields, two buttons that read the same: each says which it sends.
				.accessibilityLabel("\(sendLabel), \(label)")
		}
	}

	private func submit() {
		guard !text.isEmpty else { return }
		action(text)
		text = ""
	}
}
/// The remote screen's panel: it follows what the screen shows of the device, and its texts are the screen's.
struct RemoteScreenControlsPanel: View {
	@ObservedObject var viewModel: PlayerViewModel
	@ObservedObject var screen: RemoteScreenState

	var body: some View {
		let model = screen.model
		RemoteControlsPanel(
			controls: model.controls, enabled: model.transportEnabled,
			str: { viewModel.str($0, OutputPickerStrings().get($0)) }, send: screen.control
		)
	}
}

/// The holder's state, for the panel opened over no remote screen.
final class RemotePadState: ObservableObject {
	@Published var snapshot: RemotePlaybackSnapshot

	init(_ snapshot: RemotePlaybackSnapshot) {
		self.snapshot = snapshot
	}
}

/// The panel opened from the output sheet: without JS, on the holder's engine.
struct PlayOnPadPanel: View {
	@ObservedObject var state: RemotePadState
	let strings: OutputPickerStrings

	var body: some View {
		RemoteControlsPanel(
			controls: RemoteControls(state.snapshot.capabilities), enabled: !state.snapshot.reconnecting,
			str: { strings.get($0) },
			send: { (RemotePlayback.shared.engine as? PlayOnEngine)?.press($0) }
		)
	}
}
#endif
