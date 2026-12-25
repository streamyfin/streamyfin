import type { TFunction } from "i18next";
import { englishText } from "@/test-utils/englishCatalogue";
import { commonSubtitleLanguages } from "./api";

test("names every language of the subtitle search from the catalogue", () => {
  const languages = commonSubtitleLanguages(((key: string) =>
    englishText(key)) as TFunction);

  expect(languages).toHaveLength(32);
  expect(languages.filter(({ name }) => !name)).toEqual([]);
  // The code is what the server and OpenSubtitles are asked for.
  expect(languages).toContainEqual({ code: "ger", name: "German" });
});
