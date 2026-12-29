import i18n from "i18next";
import en from "@/translations/en.json";
import type { SettingControl, SettingUnit } from "@/utils/settings/types";
import {
  formatUnit,
  labelOf,
  optionsOf,
  sameChoice,
  UNIT_KEYS,
} from "./options";

// The real catalogue, and French for a Crowdin one: a unit written in the code
// would read the same in both languages.
beforeAll(() =>
  i18n.init({
    lng: "en",
    resources: {
      en: { translation: en },
      fr: {
        translation: {
          home: {
            settings: {
              units: {
                megabytes: "{{value}} Mo",
                gigabytes: "{{value}} Go",
                percent: "{{value}} %",
              },
            },
          },
        },
      },
    },
    fallbackLng: "en",
    interpolation: { escapeValue: false },
  }),
);

const read = (key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      en,
    );

describe("a value and its unit", () => {
  it.each<[SettingUnit, number, string]>([
    ["seconds", 30, "30 s"],
    ["minutes", 15, "15 min"],
    ["megabytes", 500, "500 MB"],
    ["megabytes", 1024, "1 GB"],
    ["megabytes", 2048, "2 GB"],
    ["megabytes", 1536, "1,536 MB"],
    ["percent", 40, "40%"],
    ["share", 0.8, "80%"],
    ["bitrate", 8_000_000, "8 Mb/s"],
    ["speed", 1.25, "1.25x"],
    ["songs", 1, "1 song"],
    ["songs", 3, "3 songs"],
  ])("reads %s %d as %s in English", (unit, value, text) => {
    expect(formatUnit(i18n.t, unit, value, "en")).toBe(text);
  });

  it.each<[SettingUnit, number, string]>([
    ["megabytes", 500, "500 Mo"],
    ["megabytes", 1024, "1 Go"],
    ["percent", 40, "40 %"],
    ["speed", 1.25, "1,25x"],
  ])("reads %s %d as %s in French", async (unit, value, text) => {
    await i18n.changeLanguage("fr");
    try {
      expect(formatUnit(i18n.t, unit, value, "fr")).toBe(text);
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("names every unit in en.json", () => {
    const missing = Object.values(UNIT_KEYS).filter(
      (key) =>
        typeof read(key) !== "string" && typeof read(`${key}_one`) !== "string",
    );

    expect(missing).toEqual([]);
  });
});

describe("the choices of a select", () => {
  const SKIP: SettingControl<string> = {
    kind: "select",
    options: [
      { value: "auto", labelKey: "home.settings.other.segment_skip_auto" },
      { value: "none", labelKey: "home.settings.other.segment_skip_none" },
    ],
  };
  const SECONDS: SettingControl<number> = {
    kind: "select",
    options: [{ value: 10 }, { value: 30 }],
    unit: "seconds",
  };
  const NAMED: SettingControl<string> = {
    kind: "select",
    options: [{ value: "marlin", name: "Marlin" }],
  };
  const SPEEDS: SettingControl<number> = {
    kind: "select",
    source: "playbackSpeeds",
    unit: "speed",
  };
  const env = (sources = {}) => ({ t: i18n.t, language: "en", sources });

  it.each<[string, SettingControl<unknown>, string[]]>([
    ["a translated label", SKIP as SettingControl<unknown>, ["Skip", "None"]],
    [
      "a number in its unit",
      SECONDS as SettingControl<unknown>,
      ["10 s", "30 s"],
    ],
    ["a proper name as written", NAMED as SettingControl<unknown>, ["Marlin"]],
  ])("reads %s", (_label, control, labels) => {
    expect(optionsOf(control, env()).map((option) => option.label)).toEqual(
      labels,
    );
  });

  it("takes the choices of a source from the page", () => {
    const speeds = [
      { value: 1, label: "1x" },
      { value: 1.5, label: "1.5x" },
    ];

    expect(
      optionsOf(
        SPEEDS as SettingControl<unknown>,
        env({ playbackSpeeds: speeds }),
      ),
    ).toEqual(speeds);
  });

  // A page that forgets a source would draw an empty menu: say which one.
  it("names the source a page did not give", () => {
    expect(() => optionsOf(SPEEDS as SettingControl<unknown>, env())).toThrow(
      "playbackSpeeds",
    );
  });

  // A value an older build stored stays as it is: it reads through its unit.
  it.each<[string, SettingControl<unknown>, unknown, string]>([
    ["a choice", SKIP as SettingControl<unknown>, "auto", "Skip"],
    [
      "a value outside the choices",
      SECONDS as SettingControl<unknown>,
      75,
      "75 s",
    ],
    ["no value", SKIP as SettingControl<unknown>, undefined, "None"],
  ])("labels %s", (_label, control, value, text) => {
    expect(labelOf(control, value, env())).toBe(text);
  });

  // A library's name can be missing: not read yet, offline, or gone from the
  // server. Its id is no name to show.
  const LIBRARIES: SettingControl<unknown> = {
    kind: "multiselect",
    source: "libraries",
  };
  it.each<[string, string[], string]>([
    ["a list by its names", ["lib-movies", "lib-shows"], "Movies, Shows"],
    ["an empty list", [], "None"],
    ["one choice without a name by its count", ["0f1e2d3c"], "1 selected"],
    [
      "a list with one name missing by its count",
      ["lib-movies", "0f1e2d3c"],
      "2 selected",
    ],
  ])("labels %s", (_label, value, text) => {
    const libraries = [
      { value: "lib-movies", label: "Movies" },
      { value: "lib-shows", label: "Shows" },
    ];

    expect(labelOf(LIBRARIES, value, env({ libraries }))).toBe(text);
  });

  // A language stored from another list of cultures, or sent by the plugin,
  // carries other fields than the server's: the old screens matched it by its
  // code, a quality by its key.
  const CULTURES: SettingControl<unknown> = {
    kind: "select",
    source: "cultures",
  };
  const BITRATES: SettingControl<unknown> = {
    kind: "select",
    source: "bitrates",
  };
  it.each<[string, SettingControl<unknown>, unknown, unknown, string]>([
    [
      "a language by its code",
      CULTURES,
      { DisplayName: "French", ThreeLetterISOLanguageName: "fre" },
      { ThreeLetterISOLanguageName: "fre" },
      "French",
    ],
    [
      "a quality by its key",
      BITRATES,
      { key: "8 Mb/s", value: 8_000_000, height: 1080 },
      { key: "8 Mb/s", value: 8_000_000 },
      "8 Mb/s",
    ],
  ])("finds %s", (_label, control, offered, stored, text) => {
    const source = "source" in control ? control.source : "cultures";
    const sources = { [source]: [{ value: offered, label: text }] };

    expect(sameChoice(offered, stored)).toBe(true);
    expect(labelOf(control, stored, env(sources))).toBe(text);
  });

  it("tells two languages apart", () => {
    expect(
      sameChoice(
        { ThreeLetterISOLanguageName: "fre" },
        { ThreeLetterISOLanguageName: "eng" },
      ),
    ).toBe(false);
  });
});
