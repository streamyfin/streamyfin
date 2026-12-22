import { readFileSync } from "node:fs";
import { join } from "node:path";
import en from "@/translations/en.json";

// The video draws into an AVSampleBufferDisplayLayer, which AirPlay cannot
// carry: picking an AirPlay route moves the sound alone (#2657). The picture
// reaches a TV through Screen Mirroring, which the player shows on its own on
// the external display. Nothing here can open the sheet; what it pins is that
// the AirPlay button says so.
const read = (file: string) =>
  readFileSync(join(__dirname, "..", file), "utf8");
const sheetSource = read("ios/Cast/OutputSheetView.swift");
// The button at the bottom of the sheet, which draws AirPlay instead of a row.
const airPlayButton = sheetSource.slice(
  sheetSource.indexOf("private struct AirPlayButton"),
  sheetSource.indexOf("private struct AirPlayPickerButton"),
);
// The sheet's own body: the scrolling list, and what is pinned under it.
const sheetBody = sheetSource.slice(
  sheetSource.indexOf("struct OutputSheetView"),
  sheetSource.indexOf("private struct OutputListView"),
);
const scrolled = sheetBody.slice(
  sheetBody.indexOf("ScrollView {"),
  sheetBody.indexOf(".scrollBounceBehavior"),
);
const pinned = sheetBody.slice(sheetBody.indexOf(".scrollBounceBehavior"));
// The sheet also opens from music, where AirPlay carries everything: the
// caption has to hold there too.
const caption = "Sound only for videos. Use Screen Mirroring for the picture.";

describe("the output sheet's AirPlay button", () => {
  test("shows the sound icon, not the video one", () => {
    expect(airPlayButton).toContain('Image(systemName: "airplayaudio")');
    expect(sheetSource).not.toContain("airplayvideo");
  });

  test("disables video device priority in the system picker", () => {
    expect(sheetSource).toContain("picker.prioritizesVideoDevices = false");
    expect(sheetSource).not.toContain("prioritizesVideoDevices = true");
  });

  test("says the picture needs Screen Mirroring, and names the route once one is picked", () => {
    expect(en.cast.output.airplay_caption).toBe(caption);
    expect(airPlayButton).toMatch(
      /if activeRoute == nil \{\s*Text\(strings\.get\("airPlayCaption"\)\)/,
    );
    expect(airPlayButton).toMatch(
      /if let activeRoute \{\s*Text\(activeRoute\)/,
    );
  });

  test("lets instructions wrap fully while keeping names limited", () => {
    const instruction = airPlayButton.slice(
      airPlayButton.indexOf("if activeRoute == nil"),
    );
    expect(instruction).toContain(
      ".fixedSize(horizontal: false, vertical: true)",
    );
    // Nothing after the instruction limits it, the outer stack included.
    expect(instruction).not.toContain(".lineLimit");
    // The route's name is limited with the button's title, before it.
    expect(airPlayButton).toMatch(
      /\.lineLimit\(nameLines\(typeSize\)\)[\s\S]*if activeRoute == nil/,
    );
  });

  // Pinned under the list, the button and its whole caption grow with the
  // text and take the receivers' height: on an iPhone SE on its side at AX5,
  // no receiver was left to pick and the button covered the title.
  test("scrolls with the receivers at the accessibility sizes, pinned under them otherwise", () => {
    expect(scrolled).toMatch(
      /if typeSize\.isAccessibilitySize \{\s*airPlayFooter\s*\}/,
    );
    expect(pinned).toMatch(
      /if !typeSize\.isAccessibilitySize \{\s*airPlayFooter\s*\}/,
    );
    expect(sheetBody.match(/AirPlayButton\(/g)).toHaveLength(1);
  });

  test("falls back on the same text when native opens the sheet", () => {
    expect(read("ios/Cast/OutputPickerStrings.swift")).toContain(
      `"airPlayCaption": "${caption}"`,
    );
    expect(
      read(
        "android/src/main/java/expo/modules/mpvplayer/cast/output/OutputPickerStrings.kt",
      ),
    ).toContain(`"airPlayCaption" to "${caption}"`);
  });
});
