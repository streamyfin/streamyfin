import type { TFunction } from "i18next";
import { BITRATES, bitrateOptions } from "./BitrateSelector";

jest.mock("./PlatformDropdown", () => ({ PlatformDropdown: () => null }));

const t = ((key: string) => `translated:${key}`) as TFunction;

const AUTO = { key: "Auto", value: undefined };
const ORIGINAL = { key: "Original", value: undefined };
const MAX = { key: "Max", value: undefined };

// The choices the settings offer, on the phone and on TV, and the item pages.
describe("the quality choices", () => {
  test("offer Auto first, named in the app language", () => {
    expect(bitrateOptions(t, MAX)[0]).toEqual({
      label: "translated:item_card.quality_auto",
      value: AUTO,
      selected: false,
    });
  });

  // The table holds the caps only; the pickers put the others in front of them.
  test("offer Auto, the original file, then every cap there is", () => {
    expect(bitrateOptions(t, MAX).map((option) => option.value)).toEqual([
      AUTO,
      ORIGINAL,
      ...BITRATES,
    ]);
  });

  // None carries a bitrate, so they are told apart by their key.
  test("tell Auto, the original file and Max apart", () => {
    const picked = (selected: { key: string }) =>
      bitrateOptions(t, selected)
        .filter((option) => option.selected)
        .map((option) => option.value.key);

    expect(picked(AUTO)).toEqual(["Auto"]);
    expect(picked(ORIGINAL)).toEqual(["Original"]);
    expect(picked(MAX)).toEqual(["Max"]);
    expect(picked({ key: "8 Mb/s" })).toEqual(["8 Mb/s"]);
  });
});
