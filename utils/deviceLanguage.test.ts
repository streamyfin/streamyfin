import { getLocales, type Locale } from "expo-localization";
import { deviceAppLanguage } from "@/utils/deviceLanguage";

jest.mock("expo-localization", () => ({ getLocales: jest.fn() }));

// What expo-localization reports for a device's first language.
const locale = (
  languageTag: string,
  languageScriptCode: string | null,
  languageRegionCode: string | null,
  // This models Android's "iw" for Hebrew. deviceAppLanguage ignores it by design.
  languageCode = languageTag.split("-")[0],
) => ({ languageTag, languageCode, languageScriptCode, languageRegionCode });

describe("deviceAppLanguage", () => {
  // Only the language code was read: zh, so the Simplified catalogue.
  test("shows a Traditional Chinese device in Traditional Chinese", () => {
    expect(deviceAppLanguage(locale("zh-Hant-TW", "Hant", "TW"))).toBe("zh-TW");
    expect(deviceAppLanguage(locale("zh-Hant-HK", "Hant", "HK"))).toBe("zh-TW");
  });

  // Android can give the region without the script.
  test("reads Traditional Chinese from the region when there is no script", () => {
    expect(deviceAppLanguage(locale("zh-TW", null, "TW"))).toBe("zh-TW");
    expect(deviceAppLanguage(locale("zh-HK", null, "HK"))).toBe("zh-TW");
    expect(deviceAppLanguage(locale("zh-MO", null, "MO"))).toBe("zh-TW");
  });

  test("keeps Simplified Chinese on the zh catalogue", () => {
    expect(deviceAppLanguage(locale("zh-Hans-CN", "Hans", "CN"))).toBe("zh");
    expect(deviceAppLanguage(locale("zh-CN", null, "CN"))).toBe("zh");
    // The script decides over the region.
    expect(deviceAppLanguage(locale("zh-Hans-HK", "Hans", "HK"))).toBe("zh");
  });

  // Only the language code was read: pt, so European Portuguese.
  test("shows a Brazilian device in Brazilian Portuguese", () => {
    expect(deviceAppLanguage(locale("pt-BR", null, "BR"))).toBe("pt-BR");
    expect(deviceAppLanguage(locale("pt-PT", null, "PT"))).toBe("pt");
  });

  // Android's Locale.getLanguage still answers Hebrew as "iw", which no
  // catalogue is under, so those devices got English. Its tag says "he".
  test("takes the language from the tag, where Hebrew is he", () => {
    expect(deviceAppLanguage(locale("he-IL", null, "IL", "iw"))).toBe("he");
  });

  test("gives the bare language otherwise", () => {
    expect(deviceAppLanguage(locale("en-US", null, "US"))).toBe("en");
    expect(deviceAppLanguage(locale("nb-NO", null, "NO"))).toBe("nb");
  });

  test("reads the device's first language when given none", () => {
    jest
      .mocked(getLocales)
      .mockReturnValueOnce([locale("zh-Hant-TW", "Hant", "TW") as Locale]);
    expect(deviceAppLanguage()).toBe("zh-TW");
  });

  test("shows English for a locale without a language", () => {
    expect(deviceAppLanguage(locale("", null, null))).toBe("en");
  });
});
