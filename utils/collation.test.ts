import { collationLocales, sortTexts, textCollator } from "@/utils/collation";

const GENRES = ["爱情", "动画", "剧情", "冒险", "喜剧", "战争", "Anime"];

describe("sortTexts", () => {
  test("orders Simplified Chinese by pinyin", () => {
    expect(sortTexts(GENRES, "zh-CN")).toEqual([
      "爱情",
      "动画",
      "剧情",
      "冒险",
      "喜剧",
      "战争",
      "Anime",
    ]);
  });

  test("orders Traditional Chinese by strokes", () => {
    expect(sortTexts(GENRES, "zh-TW")).toEqual([
      "动画",
      "冒险",
      "战争",
      "剧情",
      "爱情",
      "喜剧",
      "Anime",
    ]);
  });

  test("follows the language's own alphabet", () => {
    const names = ["Ödet", "Äventyr", "Zorro", "Ångest", "Action"];
    expect(sortTexts(names, "sv")).toEqual([
      "Action",
      "Zorro",
      "Ångest",
      "Äventyr",
      "Ödet",
    ]);
    expect(sortTexts(names, "en")).toEqual([
      "Action",
      "Ångest",
      "Äventyr",
      "Ödet",
      "Zorro",
    ]);
  });

  test("orders numbers by value", () => {
    expect(sortTexts(["Part 10", "Part 2", "Part 1"], "en")).toEqual([
      "Part 1",
      "Part 2",
      "Part 10",
    ]);
  });

  test("leaves the list it was given alone, and takes none", () => {
    const values = ["b", "a"];
    expect(sortTexts(values, "en")).toEqual(["a", "b"]);
    expect(values).toEqual(["b", "a"]);
    expect(sortTexts(undefined, "en")).toEqual([]);
  });
});

describe("collationLocales", () => {
  // Hermes takes only a tag the platform lists: Android an exact entry, else
  // the device's language; iOS the tag cut short. Both list Chinese only with
  // its script. Node finds every form itself, so the order tests above pass
  // whatever is asked for.
  test("asks for the likely script and region, then the tag, then the language", () => {
    expect(collationLocales("zh-TW")).toEqual(["zh-Hant-TW", "zh-TW", "zh"]);
    expect(collationLocales("zh-CN")).toEqual(["zh-Hans-CN", "zh-CN", "zh"]);
    expect(collationLocales("pt-BR")).toEqual(["pt-Latn-BR", "pt-BR", "pt"]);
    expect(collationLocales("sv")).toEqual(["sv-Latn-SE", "sv"]);
  });

  test("adds the subtags Intl.Locale's maximize adds", () => {
    for (const tag of ["ar", "he", "ja", "ko", "ru", "zh-HK", "sr-ME"]) {
      expect(collationLocales(tag)[0]).toBe(
        new Intl.Locale(tag).maximize().toString(),
      );
    }
  });
});

describe("textCollator", () => {
  test("asks for Chinese by its full tags", () => {
    expect(textCollator("zh-TW").resolvedOptions().locale).toBe("zh-Hant-TW");
    expect(textCollator("zh-CN").resolvedOptions().locale).toBe("zh-Hans-CN");
  });

  test("builds one collator per language", () => {
    expect(textCollator("sv")).toBe(textCollator("sv"));
    expect(textCollator("sv")).not.toBe(textCollator("de"));
  });
});
