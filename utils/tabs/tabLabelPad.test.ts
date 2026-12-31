import fs from "node:fs";
import path from "node:path";
import { TAB_LABEL_MAX_UNITS } from "@/constants/TabBar";
import { padTabLabel, tabLabelPad, tabLabelUnits } from "./tabLabelPad";

const FRENCH = ["Accueil", "Bibliothèque", "More"];
const POLISH = ["Strona główna", "Biblioteka", "More"];
const ENGLISH = ["Home", "Library", "More"];
// With a library pinned to the bar.
const FRENCH_PINNED = ["Accueil", "Bibliothèque", "Films", "More"];

const CASES: [string, number, string[], number][] = [
  ["an iPad Pro 11 in French", 800, FRENCH, 23],
  ["an iPad Pro 11 in Polish", 800, POLISH, 23],
  ["an iPad Pro 11 in English", 800, ENGLISH, 28],
  ["an iPad 1180 wide in French", 770, FRENCH, 22],
  ["an iPad mini in French", 723, FRENCH, 19],
  ["an iPad mini in Polish", 723, POLISH, 18],
  ["an iPad 13 in French", 956, FRENCH, 33],
  ["an iPad Pro 11 in French, a library pinned", 800, FRENCH_PINNED, 14],
  ["an iPad mini in French, a library pinned", 723, FRENCH_PINNED, 10],
  ["an iPad 13 in French, a library pinned", 956, FRENCH_PINNED, 20],
  ["a label of 14 signs", 800, ["Home", "A".repeat(14), "More"], 0],
  ["a label of 7 wide signs", 800, ["Home", "ア".repeat(7), "More"], 0],
  ["a bar the short capsule barely fits", 300, FRENCH, 0],
  ["no label at all", 800, [], 0],
];

test.each(CASES)("%s", (_label, barWidth, labels, pad) => {
  expect(tabLabelPad({ barWidth, labels })).toBe(pad);
});

// The capsule as measured: a case per label, each as wide as the widest one.
test.each(CASES.filter(([, , , pad]) => pad > 0))(
  "%s: the capsule stays in its room",
  (_label, barWidth, labels) => {
    const pad = tabLabelPad({ barWidth, labels });
    const widest = Math.max(...labels.map((label) => label.length));
    // Each case adds 40 to its label and overlaps the next by 16, 4 at each end.
    const cases = labels.length * (widest * 5.4 + 2 * pad * 2.85 + 40);
    const capsule = cases - (labels.length - 1) * 16 + 8;
    expect(capsule).toBeLessThanOrEqual(barWidth - 90);
  },
);

test("a wide sign of East Asia counts for two", () => {
  expect(tabLabelUnits("ホーム")).toBe(6);
  expect(tabLabelUnits("媒体库")).toBe(6);
  expect(tabLabelUnits("라이브러리")).toBe(10);
  expect(tabLabelUnits("Bibliothèque")).toBe(12);
});

test("the spaces go on both sides and never break", () => {
  expect(padTabLabel("Home", 2)).toBe("\u200e\u00a0\u00a0Home\u00a0\u00a0");
  expect(padTabLabel("Home", 0)).toBe("Home");
});

// In a line that runs right to left iOS leaves the spaces at its end out of the
// label: the word sat 38 points beside its icon in Arabic.
test("an Arabic or Hebrew label starts as a left to right line", () => {
  expect(padTabLabel("الرئيسية", 1)).toBe("\u200e\u00a0الرئيسية\u00a0");
  expect(padTabLabel("בית", 1)).toBe("\u200e\u00a0בית\u00a0");
});

// Past the limit the app shows the short capsule: nothing is cut, but that
// language loses the wide one. Measure the capsule on an iPad before raising
// the limit, or list the language here.
test("every language's labels are short enough for the wide capsule", () => {
  const folder = path.join(__dirname, "../../translations");
  const tabsOf = (file: string): Record<string, string | undefined> =>
    JSON.parse(fs.readFileSync(path.join(folder, file), "utf8")).tabs ?? {};
  const english = tabsOf("en.json");
  const files = fs.readdirSync(folder).filter((file) => file.endsWith(".json"));
  expect(files.length).toBeGreaterThan(30);

  const tooLong = files.flatMap((file) => {
    const tabs = tabsOf(file);
    return ["home", "library", "more"]
      .map((key) => tabs[key] || english[key] || "")
      .filter((label) => tabLabelUnits(label) > TAB_LABEL_MAX_UNITS)
      .map((label) => `${file}: ${label}`);
  });

  expect(tooLong).toEqual([]);
});
