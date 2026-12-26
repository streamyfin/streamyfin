import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(
  join(__dirname, "../ios/NativePlayer/Views/PlayerCenterControls.swift"),
  "utf8",
);
const row =
  source
    .split("private func row(_ density: Density", 2)[1]
    ?.split("// MARK: - Remote row", 1)[0] ?? "";
/** The play/pause button: what it shows, then what is set on the button. */
const [, label = "", modifiers = ""] =
  /viewModel\.togglePlayPause\(\)\n\t{3}\} label: \{\n([\s\S]*?)\n\t{3}\}\n([\s\S]*?)\n\n/.exec(
    row,
  ) ?? [];

// SwiftUI sends no tap to a view at opacity 0: hidden while the file loads,
// seconds on a slow server, the button could not pause it.
describe("iOS play/pause button while loading", () => {
  test("hides its icon under the spinner, not itself", () => {
    expect(label).toContain("viewModel.isBuffering ? 0 : 1");
    expect(modifiers).not.toMatch(/isBuffering|opacity|disabled/);
  });

  test("keeps a name for VoiceOver without its icon", () => {
    expect(modifiers).toContain(
      '.accessibilityLabel(viewModel.isPlaying ? viewModel.str("pause", "Pause") : viewModel.str("play", "Play"))',
    );
  });
});
