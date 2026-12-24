import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (file: string) =>
  readFileSync(join(__dirname, "../ios/NativePlayer", file), "utf8");

// A record without the field drops what JS sends, with no error. This Swift
// only runs inside the app.
describe("iOS technical info under Auto", () => {
  test.each([
    [
      "the config record reads the line from JS",
      "PlayerConfig.swift",
      /@Field var autoQuality: String\?/,
    ],
    [
      "each stream loaded brings its own",
      "PlayerViewModel.swift",
      /autoQuality = config\.stream\.autoQuality/,
    ],
    [
      "the panel lists it",
      "Views/TechnicalInfoOverlay.swift",
      /if let autoQuality = viewModel\.autoQuality \{ entries\.append\(\(viewModel\.str\("quality", "Quality"\), autoQuality\)\) \}/,
    ],
  ])("%s", (_, file, code) => {
    expect(source(file)).toMatch(code);
  });
});
