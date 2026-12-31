import type { TFunction } from "i18next";
import { BITRATES, type Bitrate, bitrateOptions } from "./BitrateSelector";

jest.mock("./PlatformDropdown", () => ({ PlatformDropdown: () => null }));

const t = ((key: string) => `translated:${key}`) as TFunction;

const AUTO = { key: "Auto", value: undefined };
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

  // The table holds the caps only; the pickers put Auto in front of them.
  test("offer Auto, then every cap there is", () => {
    expect(bitrateOptions(t, MAX).map((option) => option.value)).toEqual([
      AUTO,
      ...BITRATES,
    ]);
  });

  test("leave out those well over the version's bitrate", () => {
    const version = {
      MediaStreams: [{ Type: "Video" as const, BitRate: 1_200_000 }],
    };
    expect(
      bitrateOptions(t, MAX, version).map((option) => option.value.key),
    ).toEqual(["Auto", "Max", "1.5 Mbps", "720 kbps", "420 kbps"]);
  });

  // Neither carries a bitrate, so they are told apart by their key.
  test("tell Auto and Max apart", () => {
    const picked = (selected: Bitrate) =>
      bitrateOptions(t, selected)
        .filter((option) => option.selected)
        .map((option) => option.value.key);

    expect(picked(AUTO)).toEqual(["Auto"]);
    expect(picked(MAX)).toEqual(["Max"]);
    expect(picked({ key: "8 Mbps", value: 8_000_000 })).toEqual(["8 Mbps"]);
  });
});
