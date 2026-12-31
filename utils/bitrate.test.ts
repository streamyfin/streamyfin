import type { TFunction } from "i18next";
import { BITRATES } from "@/constants/Playback";
import {
  AUTO_BITRATE,
  bitrateLabel,
  bitrateOf,
  forcesOriginalFile,
  fromNativeQualityIndex,
  liveTvBitrateRequest,
  MAX_BITRATE,
  PLAYBACK_BITRATES,
  parseBitrateParam,
  playerQualityOptions,
  routeBitrateParam,
  toBitrateParam,
  toBitrateRequest,
  toDownloadBitrate,
  toNativeQualityIndex,
  withDefaultBitrate,
} from "./bitrate";

const EIGHT_MBPS = { key: "8 Mb/s", value: 8_000_000 };

const CAPS = [
  "Max",
  "8 Mb/s",
  "4 Mb/s",
  "2 Mb/s",
  "1 Mb/s",
  "500 Kb/s",
  "250 Kb/s",
];

describe("the qualities", () => {
  // Auto first in the shared table changed what its first entry meant for
  // every reader, the remote quality of the Cast stack among them.
  test("list the caps from Max down, without Auto", () => {
    expect(BITRATES.map((bitrate) => bitrate.key)).toEqual(CAPS);
  });

  test("offer Auto first on this device's pickers, then every cap", () => {
    expect(PLAYBACK_BITRATES.map((bitrate) => bitrate.key)).toEqual([
      "Auto",
      ...CAPS,
    ]);
  });
});

describe("a quality on its way to the player", () => {
  test("stays Auto, for the player to measure", () => {
    expect(toBitrateRequest(AUTO_BITRATE)).toBe("auto");
    expect(toBitrateParam(AUTO_BITRATE)).toBe("auto");
    expect(parseBitrateParam("auto")).toBe("auto");
  });

  // Saying nothing now asks for the default quality, so no cap is said.
  test("says Max, which sets no cap", () => {
    expect(toBitrateRequest(MAX_BITRATE)).toBe("max");
    expect(toBitrateParam(MAX_BITRATE)).toBe("max");
    expect(parseBitrateParam("max")).toBe("max");
  });

  test("carries a fixed quality in bit/s", () => {
    expect(toBitrateRequest(EIGHT_MBPS)).toBe(8_000_000);
    expect(parseBitrateParam(toBitrateParam(EIGHT_MBPS))).toBe(8_000_000);
  });

  test("is left to the default when the route names none", () => {
    expect(parseBitrateParam("")).toBeUndefined();
    expect(parseBitrateParam(undefined)).toBeUndefined();
    expect(parseBitrateParam("Max")).toBeUndefined();
  });

  // The native player hands back the index of the entry picked, and keeps -1
  // for Max: Auto needs one of its own to come back as Auto.
  test("tells Auto from Max in the native player's quality menu", () => {
    expect(toNativeQualityIndex("auto")).toBe(-2);
    expect(toNativeQualityIndex("max")).toBe(-1);
    expect(toNativeQualityIndex(8_000_000)).toBe(8_000_000);
    expect(fromNativeQualityIndex(-2)).toBe("auto");
    expect(fromNativeQualityIndex(-1)).toBe("max");
    expect(fromNativeQualityIndex(8_000_000)).toBe(8_000_000);
  });
});

// A Play command from another client, a Top Shelf tile and a SyncPlay group
// start an item without a quality.
describe("a playback that names no quality", () => {
  test("plays at the default one", () => {
    expect(withDefaultBitrate(undefined, AUTO_BITRATE)).toBe("auto");
    expect(withDefaultBitrate(undefined, MAX_BITRATE)).toBe("max");
    expect(withDefaultBitrate(undefined, EIGHT_MBPS)).toBe(8_000_000);
  });

  test("plays at Auto, the app's default, before the settings are read", () => {
    expect(withDefaultBitrate(undefined, undefined)).toBe("auto");
  });

  test("leaves a quality that is named as it is", () => {
    expect(withDefaultBitrate("max", AUTO_BITRATE)).toBe("max");
    expect(withDefaultBitrate("auto", MAX_BITRATE)).toBe("auto");
    expect(withDefaultBitrate(4_000_000, AUTO_BITRATE)).toBe(4_000_000);
  });

  // The players' quality menus read the route: one that names no quality
  // marks the default.
  test("is marked at Max in the player's menu for live TV that names none", () => {
    const options = playerQualityOptions(
      ((key: string) => key) as never,
      undefined,
      { key: "4 Mb/s", value: 4_000_000 },
      { Type: "TvChannel" },
    );

    expect(options.find((option) => option.selected)?.value).toBe("max");
  });

  test("is marked at the default quality in the player's menu", () => {
    expect(routeBitrateParam("", AUTO_BITRATE)).toBe("auto");
    expect(routeBitrateParam(undefined, EIGHT_MBPS)).toBe("8000000");
    expect(routeBitrateParam("max", AUTO_BITRATE)).toBe("max");
  });
});

describe("a download", () => {
  // A file has no connection to adapt to.
  test("is made at Max when the quality is Auto", () => {
    expect(toDownloadBitrate(AUTO_BITRATE)).toEqual({
      key: "Max",
      value: undefined,
    });
  });

  test("keeps any other quality", () => {
    expect(toDownloadBitrate(EIGHT_MBPS)).toEqual({
      key: "8 Mbps",
      value: 8_000_000,
    });
    expect(toDownloadBitrate(MAX_BITRATE)).toEqual(MAX_BITRATE);
  });

  // The settings still offer the shorter list.
  test.each([
    ["2 Mb/s", 2_000_000, "1.5 Mbps"],
    ["1 Mb/s", 1_000_000, "720 kbps"],
    ["500 Kb/s", 500_000, "420 kbps"],
    ["250 Kb/s", 250_000, "420 kbps"],
  ])("goes from %s to one the sheet offers", (key, value, offered) => {
    expect(toDownloadBitrate({ key, value }).key).toBe(offered);
  });

  test.each([
    [undefined, "Max"],
    [10_000_000, "10 Mbps"],
    [720_000, "720 kbps"],
    // Made before the list changed.
    [2_000_000, "2 Mb/s"],
    [250_000, "250 Kb/s"],
    [123, "123"],
  ])("at %s is named %s", (value, key) => {
    expect(bitrateOf(value)).toEqual({ key, value });
  });
});

describe("never transcoding at Max", () => {
  const ON = { neverTranscodeAtMax: true };
  const film = { Type: "Movie" };

  test("forces the original file at Max once the setting is on", () => {
    expect(forcesOriginalFile("max", ON, film)).toBe(true);
    expect(forcesOriginalFile("max", ON, null)).toBe(true);
  });

  test("changes nothing while the setting is off, or not read yet", () => {
    expect(
      forcesOriginalFile("max", { neverTranscodeAtMax: false }, film),
    ).toBe(false);
    expect(forcesOriginalFile("max", undefined, film)).toBe(false);
  });

  test.each(["auto", 8_000_000] as const)("leaves %s alone", (request) => {
    expect(forcesOriginalFile(request, ON, film)).toBe(false);
  });

  // Live TV goes to Max by itself, and a channel may need a transcode.
  test.each(["TvChannel", "Program"])("leaves a %s alone", (Type) => {
    expect(forcesOriginalFile("max", ON, { Type })).toBe(false);
  });
});

describe("bitrateLabel", () => {
  const t = ((key: string) => `translated:${key}`) as TFunction;

  test("names Auto in the app language", () => {
    expect(bitrateLabel(t, AUTO_BITRATE)).toBe(
      "translated:item_card.quality_auto",
    );
  });

  test("names the other qualities by their key", () => {
    expect(bitrateLabel(t, MAX_BITRATE)).toBe("Max");
    expect(bitrateLabel(t, EIGHT_MBPS)).toBe("8 Mb/s");
  });
});

describe("liveTvBitrateRequest", () => {
  const channel = { Type: "TvChannel" };
  const program = { Type: "Program" };
  const movie = { Type: "Movie" };

  // The guide and the channel grid play Live TV without a cap: Auto never
  // measures for it, and no quality given means the default, so Auto too.
  test("plays live television without a cap under Auto or no quality", () => {
    expect(liveTvBitrateRequest(channel, "auto")).toBe("max");
    expect(liveTvBitrateRequest(program, undefined)).toBe("max");
  });

  test("keeps a bitrate picked by hand for live television", () => {
    expect(liveTvBitrateRequest(channel, 4_000_000)).toBe(4_000_000);
  });

  test("leaves anything but live television as it is", () => {
    expect(liveTvBitrateRequest(movie, "auto")).toBe("auto");
    expect(liveTvBitrateRequest(undefined, undefined)).toBeUndefined();
  });
});
