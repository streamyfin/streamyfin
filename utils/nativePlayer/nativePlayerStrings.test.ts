import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TFunction } from "i18next";
import { englishText } from "@/test-utils/englishCatalogue";
import { audioPlayerStrings } from "@/utils/audioPlayer/buildAudioPlayerConfig";
import { buildNativePlayerStrings } from "./buildNativePlayerConfig";

const MODULE = join(__dirname, "../../modules/mpv-player");
const ANDROID = join(MODULE, "android/src/main/java/expo/modules/mpvplayer");
const KOTLIN = join(ANDROID, "nativeplayer");
const SWIFT = join(MODULE, "ios/NativePlayer");

const sources = (directory: string, extension: string) =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(extension))
    .map((file) => readFileSync(join(directory, file), "utf8"))
    .join("\n");

/** The names the native player asks for, which it answers in English when JS did not send one. */
const askedFor = (source: string, call: RegExp) => [
  ...new Set([...source.matchAll(call)].map(([, name]) => name)),
];

const t = ((key: string) => englishText(key)) as unknown as TFunction;
const sent = buildNativePlayerStrings(t);
// The music and audiobook screens are drawn by the same native code, with names of their own.
const sentWithAudio = {
  ...audioPlayerStrings(t, { back: 10, forward: 30 }),
  ...sent,
};

test.each([
  ["Kotlin", KOTLIN, ".kt", /\b(?:strings\.get|[vV]iewModel\.str)\("(\w+)"/g],
  ["Swift", SWIFT, ".swift", /\bstr\("(\w+)"/g],
])(
  "JS sends every text the %s player asks for",
  (_name, directory, extension, call) => {
    const names = askedFor(sources(directory, extension), call);

    expect(names.length).toBeGreaterThan(30);
    expect(
      names.filter((name) => !(sentWithAudio as Record<string, string>)[name]),
    ).toEqual([]);
  },
);

// A screen reader says it as it is written, so a literal is English in every language.
test("no Kotlin player control is described by a text of its own", () => {
  expect(
    sources(KOTLIN, ".kt").match(
      /contentDescription = (?:if \(.*\) )?"[A-Z]\w.*/g,
    ) ?? [],
  ).toEqual([]);
});

// The SyncPlay texts only come with a group: a control that is always there would be read in English without one.
test("no Kotlin control takes from SyncPlay a name the player already has", () => {
  const described =
    sources(KOTLIN, ".kt").match(/contentDescription = .*\bsyncStr\(.*/g) ?? [];

  expect(described.length).toBeGreaterThan(0);
  expect(
    described.filter(
      (line) =>
        !line.includes("syncPlayActive") &&
        askedFor(line, /syncStr\("(\w+)"/g).some((name) => name in sent),
    ),
  ).toEqual([]);
});

// The notification and both picture in picture windows: the text follows the icon.
test("no Android playback button is named by a text of its own", () => {
  const kotlin = sources(ANDROID, ".kt");

  expect(kotlin).toMatch(/ic_media_next, PlaybackLabels\./);
  expect(
    kotlin.match(/ic_media_\w+[\s)]*,\s*(?:if \(.*?\) )?"[A-Z].*/g) ?? [],
  ).toEqual([]);
});

// FPS and HDR read the same in every language, and "A" is the size of the letters beside the text size.
test.each([
  [
    "Kotlin",
    KOTLIN,
    ".kt",
    /(?:\btext = |\bText\(|Row\()"(\w*[A-Za-z]\w*[^"]*)"/g,
  ],
  ["Swift", SWIFT, ".swift", /\bText\("([A-Za-z][^"]*)"/g],
])(
  "no text of the %s player is written in the code",
  (_name, directory, extension, literal) => {
    const code = sources(directory, extension);

    expect(code).toMatch(/viewModel\.str(?:ings\.get)?\(/);
    expect(
      askedFor(code, literal).filter(
        (text) => !["FPS", "HDR", "A"].includes(text),
      ),
    ).toEqual([]);
  },
);
