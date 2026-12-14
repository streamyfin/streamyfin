import { sortTexts, textCollator } from "@/utils/collation";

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

describe("textCollator", () => {
  // Hermes on iOS cut zh-TW to zh, Simplified Chinese's pinyin order: iOS
  // lists Traditional Chinese only as zh-Hant-TW. Node resolves zh-TW itself,
  // so the stroke order test above would pass without the full tag.
  test("asks for Traditional Chinese by its full tag", () => {
    expect(textCollator("zh-TW").resolvedOptions().locale).toBe("zh-Hant-TW");
  });

  test("builds one collator per language", () => {
    expect(textCollator("sv")).toBe(textCollator("sv"));
    expect(textCollator("sv")).not.toBe(textCollator("de"));
  });
});
