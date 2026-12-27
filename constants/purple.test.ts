import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Colors } from "@/constants/Colors";

// The app has two purples: Colors.primary (purple-600) for what is filled, and
// Colors.primaryLightRGB (purple-400) for text and thin icons, which the first
// leaves hard to read on black. Eleven had crept in, two of them side by side in
// the menus.
const ROOT = join(__dirname, "..");
const FOLDERS = ["app", "components"];

const OTHER_CLASS =
  /\b(?:purple-(?!400\b|600\b)|violet-|fuchsia-)(?:50|[1-9]00|950)\b/g;
// Tailwind's own purples as hex, and three that were written by hand.
const { purple, violet, fuchsia } = require("tailwindcss/colors");
const HEX = new RegExp(
  `(?:${[purple, violet, fuchsia]
    .flatMap((shades) => Object.values(shades))
    .concat(["#9334e9", "#c9a3ff", "#bb86fc"])
    .join("|")})\\b`,
  "gi",
);

const sources = FOLDERS.flatMap((folder) =>
  readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/test\.tsx?$/.test(file))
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

  it("takes them from Colors, not written out", () => {
    expect(found(HEX)).toEqual([]);
  });

  it("gives purple-600 the value of Colors.primary", () => {
    const { theme } = require("../tailwind.config.js");
    expect(theme.extend.colors.purple[600]).toBe(Colors.primary);
  });
});
