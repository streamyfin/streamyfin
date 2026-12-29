import { renderHook } from "@testing-library/react-native";
import { usePlayedDayLabel } from "./usePlayedDayLabel";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

describe("usePlayedDayLabel", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 11, 27, 0, 30) });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  const label = async (date?: Date | string | null) => {
    const { result } = await renderHook(() => usePlayedDayLabel());
    return result.current(date instanceof Date ? date.toISOString() : date);
  };

  test("goes by the calendar day, not by 24 hours", async () => {
    expect(await label(new Date(2026, 11, 27, 0, 5))).toBe("upcoming.today");
    expect(await label(new Date(2026, 11, 26, 23, 50))).toBe(
      "upcoming.yesterday",
    );
  });

  test("writes out an older day, with the year once it is another one", async () => {
    expect(await label(new Date(2026, 11, 14, 12))).toBe("Dec 14");
    expect(await label(new Date(2025, 11, 14, 12))).toBe("Dec 14, 2025");
  });

  test.each([[null], [undefined], ["not a date"]])(
    "says nothing for %s",
    async (value) => {
      expect(await label(value)).toBeNull();
    },
  );
});
