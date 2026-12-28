import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Colors } from "@/constants/Colors";

// The app has two purples: Colors.primary for what is filled, and Colors.accent
// for text and thin icons, which the first leaves hard to read on black. Eleven had crept in, two of them side by side in
// the menus.
const ROOT = join(__dirname, "..");
const FOLDERS = ["app", "components"];

// The palette's classes are primary and accent: none of Tailwind's.
const OTHER_CLASS = /\b(?:purple|violet|fuchsia)-(?:50|[1-9]00|950)\b/g;
// Tailwind's own purples as hex, and three that were written by hand.
const { purple, violet, fuchsia } = require("tailwindcss/colors");
const SHADES: string[] = [purple, violet, fuchsia]
  .flatMap((shades) => Object.values<string>(shades))
  .concat(["#9334e9", "#c9a3ff", "#bb86fc"]);
const HEX = new RegExp(`(?:${SHADES.join("|")})\\b`, "gi");
// The same as rgb() or rgba(). The two of the app may be written so, for a tint
// that lets the background through.
const OWN = [Colors.primary.toLowerCase(), Colors.accent];
const RGB = new RegExp(
  `rgba?\\(\\s*(?:${SHADES.filter((hex) => !OWN.includes(hex.toLowerCase()))
    .map((hex) =>
      [1, 3, 5]
        .map((at) => Number.parseInt(hex.slice(at, at + 2), 16))
        .join("[\\s,]+"),
    )
    .join("|")})\\b`,
  "gi",
);

const sources = FOLDERS.flatMap((folder) =>
  readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/test\.tsx?$/.test(file))
    // The lint specs write probes here and delete them while this one runs.
    .filter((file) => !file.includes(".lint-probe-"))
    .map((file) => join(folder, file)),
);

const found = (pattern: RegExp) =>
  sources.flatMap((file) =>
    (readFileSync(join(ROOT, file), "utf8").match(pattern) ?? []).map(
      (match) => `${file}: ${match}`,
    ),
  );

describe("the app's two purples", () => {
  it("finds the sources", () => {
    expect(sources.length).toBeGreaterThan(100);
  });

  it("uses no other purple class", () => {
    expect(found(OTHER_CLASS)).toEqual([]);
  });

  it.each(["bg-violet-400", "text-fuchsia-600", "border-purple-500"])(
    "would catch %s",
    (name) => expect(name.match(OTHER_CLASS)).not.toBeNull(),
  );

  it.each(["#c026d3", "#A78BFA", "#9334E9"])("would catch %s", (hex) =>
    expect(hex.match(HEX)).not.toBeNull(),
  );

  it.each(["rgba(168, 85, 247, 0.9)", "rgb(147 51 234)"])(
    "would catch %s",
    (rgb) => expect(rgb.match(RGB)).not.toBeNull(),
  );

  it.each(["rgba(147, 52, 233, 0.3)", "rgba(192, 132, 252, 0.3)"])(
    "allows %s, a tint of its own",
    (rgb) => expect(rgb.match(RGB)).toBeNull(),
  );

  it("takes them from Colors, not written out", () => {
    expect([...found(HEX), ...found(RGB)]).toEqual([]);
  });

  it("has just those two in the palette", () => {
    const shades = SHADES.map((hex) => hex.toLowerCase());
    const inPalette = Object.values(Colors).filter((color) =>
      shades.includes(color.toLowerCase()),
    );
    expect(inPalette).toEqual([Colors.primary, Colors.accent]);
  });
});
