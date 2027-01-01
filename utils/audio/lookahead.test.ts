import { defaultValues } from "@/utils/atoms/settings";
import { lookaheadBudgetBytes } from "./lookahead";

const MB = 1024 * 1024;

describe("what the look-ahead may fill", () => {
  it.each([
    ["the size set", { audioMaxCacheSizeMB: 100 }, 50],
    ["the default without one", {}, defaultValues.audioMaxCacheSizeMB / 2],
    [
      "the default before the settings load",
      null,
      defaultValues.audioMaxCacheSizeMB / 2,
    ],
  ])("is half of %s", (_name, settings, megabytes) => {
    expect(lookaheadBudgetBytes(settings)).toBe(megabytes * MB);
  });
});
