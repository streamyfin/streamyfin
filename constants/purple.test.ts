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
// Tailwind's own purples as hex, written out because Tailwind 4 only has them in
// oklch, and three that were written by hand.
const SHADES = [
  // purple
  "#faf5ff",
  "#f3e8ff",
  "#e9d5ff",
  "#d8b4fe",
  "#c084fc",
  "#a855f7",
  "#9333ea",
  "#7e22ce",
  "#6b21a8",
  "#581c87",
  "#3b0764",
  // violet
  "#f5f3ff",
  "#ede9fe",
  "#ddd6fe",
  "#c4b5fd",
  "#a78bfa",
  "#8b5cf6",
  "#7c3aed",
  "#6d28d9",
  "#5b21b6",
  "#4c1d95",
  "#2e1065",
  // fuchsia
  "#fdf4ff",
  "#fae8ff",
  "#f5d0fe",
  "#f0abfc",
  "#e879f9",
  "#d946ef",
  "#c026d3",
  "#a21caf",
  "#86198f",
  "#701a75",
  "#4a044e",
  // by hand
  "#9334e9",
  "#c9a3ff",
  "#bb86fc",
];
const HEX = new RegExp(`(?:${SHADES.join("|")})\\b`, "gi");
// The same as rgb() or rgba(). The two of the app may be written so, for a tint
// that lets the background through.
const OWN = [Colors.primary.toLowerCase(), "#c084fc"];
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

const sourcesIn = (folder: string): string[] =>
  readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      // The lint specs write probes here and delete them while this one runs.
      return entry.name.startsWith(".") ? [] : sourcesIn(path);
    }
    return /\.tsx?$/.test(path) && !/test\.tsx?$/.test(path) ? [path] : [];
  });

const sources = FOLDERS.flatMap(sourcesIn);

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

  it("gives purple-600 the value of Colors.primary", () => {
    const theme = readFileSync(join(ROOT, "global.css"), "utf8");
    expect(theme).toContain(
      `--color-purple-600: ${Colors.primary.toLowerCase()};`,
    );
  });
});
