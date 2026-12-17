import { readFileSync } from "node:fs";
import { join } from "node:path";
import en from "@/translations/en.json";

// The video draws into an AVSampleBufferDisplayLayer, which AirPlay cannot
// carry: picking an AirPlay route moves the sound alone (#2657). The picture
// reaches a TV through Screen Mirroring, which the player shows on its own on
// the external display. Nothing here can open the sheet; what it pins is that
// the AirPlay row says so.
const read = (file: string) =>
  readFileSync(join(__dirname, "..", file), "utf8");
const sheetSource = read("ios/Cast/OutputSheetView.swift");
// The sheet also opens from music, where AirPlay carries everything: the
// caption has to hold there too.
const caption = "Sound only for videos. Use Screen Mirroring for the picture.";

describe("the output sheet's AirPlay row", () => {
  test("shows the sound icon, not the video one", () => {
    expect(sheetSource).toMatch(/SheetRow\(\s*icon: "airplayaudio"/);
    expect(sheetSource).not.toContain("airplayvideo");
  });

  test("disables video device priority in the system picker", () => {
    expect(sheetSource).toContain("picker.prioritizesVideoDevices = false");
    expect(sheetSource).not.toContain("prioritizesVideoDevices = true");
  });

  test("says the picture needs Screen Mirroring, and names the route once one is picked", () => {
    expect(en.cast.output.airplay_caption).toBe(caption);
    expect(sheetSource).toMatch(
      /caption: activeRoute \?\? strings\.get\("airPlayCaption"\),\s*showFullCaption: activeRoute == nil/,
    );
  });

  test("lets instructions wrap fully while keeping names limited", () => {
    expect(sheetSource).toContain("showFullCaption: showFullCaption");
    expect(sheetSource).toContain(
      ".lineLimit(showFullCaption ? nil : nameLines(typeSize))",
    );
    expect(sheetSource).toContain(
      ".fixedSize(horizontal: false, vertical: showFullCaption)",
    );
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
