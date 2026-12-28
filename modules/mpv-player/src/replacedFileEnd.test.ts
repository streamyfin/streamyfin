import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (file: string) =>
  readFileSync(join(__dirname, "../ios", file), "utf8");

const endFileCase =
  source("MPVLayerRenderer.swift")
    .split("case MPV_EVENT_END_FILE:", 2)[1]
    ?.split("case MPV_EVENT_PROPERTY_CHANGE:", 1)[0] ?? "";
const engineEnd =
  source("PlayerEngine.swift")
    .split("func rendererDidReachEnd(", 2)[1]
    ?.split("\n\t}", 1)[0] ?? "";

// The countdown asks for the next episode as the current one ends, so the end of
// the old file can reach the player after the next file was asked for. Taken for
// the end of that next file, it closes the player on it or skips it.
// The renderer needs mpv, so its Swift only runs inside the app.
// Android: ReplacedFileEndTest drives the renderer itself.
describe("the end of a file the iOS player is replacing", () => {
  test("is announced with the load it belongs to", () => {
    expect(endFileCase).toMatch(
      /MPV_END_FILE_REASON_EOF \{\s*let generation = activeLoadGeneration\s[\s\S]*?rendererDidReachEnd\(self, loadGeneration: generation\)/,
    );
  });

  test("finishes nothing once another file was asked for", () => {
    expect(engineEnd).toMatch(
      /DispatchQueue\.main\.async[\s\S]*guard let self, loadGeneration == self\.loadGeneration else \{ return \}\s*self\.delegate\?\.engineDidReachEnd\(self\)/,
    );
  });
});
