import { langEq, languageKey } from "./subtitleUtils";

test("gives every spelling of a language one key", () => {
  expect(new Set(["de", "deu", "ger", "GER"].map(languageKey)).size).toBe(1);
});

test("keeps the variants of a language apart", () => {
  const keys = ["por", "pt-BR", "pt-PT", "zh-Hans", "zh-Hant", "sr-Latn-RS"];
  expect(new Set(keys.map(languageKey)).size).toBe(keys.length);
  expect(languageKey("zh-TW")).toBe("chi-hant-tw");
});

test("reads as a tag of the language it was made from", () => {
  for (const tag of ["swe", "pt-BR", "zh-TW", "sr-Latn-RS", "ca-valencia"]) {
    expect(langEq(languageKey(tag), tag)).toBe(true);
  }
});
