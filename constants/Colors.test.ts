import { readFileSync } from "node:fs";
import { join } from "node:path";
import resolveConfig from "tailwindcss/resolveConfig";
import { contrastRatio } from "@/utils/remotePlayer/remoteTint";
import tailwindConfig from "../tailwind.config";
import { Colors } from "./Colors";

/** Tailwind writes these as an opacity: `white/10` for `white10`. */
const TRANSLUCENT = /^(?:white|black)(\d\d)$/;
const kebab = (name: string) =>
  name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

describe("the palette", () => {
  test("Tailwind has every token, with the same value, and no other color", () => {
    const expected = Object.fromEntries(
      Object.entries(Colors)
        .filter(([name]) => !TRANSLUCENT.test(name))
        .map(([name, value]) => [kebab(name), value]),
    );

    expect(tailwindConfig.theme?.colors).toEqual({
      ...expected,
      transparent: "transparent",
    });
  });

  test("every translucent white and black has its Tailwind opacity", () => {
    const { opacity } = resolveConfig(tailwindConfig).theme as {
      opacity: Record<string, string>;
    };
    const steps = Object.keys(Colors)
      .map((name) => TRANSLUCENT.exec(name)?.[1])
      .filter((step) => step !== undefined)
      .map((step) => String(Number(step)));

    expect(steps.filter((step) => !(step in opacity))).toEqual([]);
  });
});

/** What WCAG AA asks of normal text. */
const READABLE = 4.5;

// The pairs docs/conventions/colors.md approves.
describe("text contrast", () => {
  test.each(
    (["foreground", "foregroundMuted", "accent"] as const).flatMap((text) =>
      (["black", "surface", "surfaceRaised"] as const).map(
        (background) => [text, background] as const,
      ),
    ),
  )("%s reads on %s", (text, background) => {
    expect(
      contrastRatio(Colors[text], Colors[background]),
    ).toBeGreaterThanOrEqual(READABLE);
  });

  test.each([
    ["white", "primary"],
    ["white", "dangerDark"],
    ["black", "white"],
  ] as const)("%s reads on a %s fill", (text, fill) => {
    expect(contrastRatio(Colors[text], Colors[fill])).toBeGreaterThanOrEqual(
      READABLE,
    );
  });
});

// Native code cannot import the palette. Nothing but this test keeps its
// copies in step.
describe("native copies of the brand purples", () => {
  const PLAYER_ANDROID =
    "modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/nativeplayer/ui/PlayerTheme.kt";
  const PLAYER_IOS =
    "modules/mpv-player/ios/NativePlayer/Views/CastGlyph.swift";
  const LIVE_ACTIVITY =
    "targets/StreamyfinDownloadActivity/DownloadActivityWidget.swift";

  const declared = (path: string, pattern: RegExp): string[] => {
    const source = readFileSync(join(__dirname, "..", path), "utf8");
    const match = source.match(pattern);
    if (!match) throw new Error(`${pattern} not found in ${path}`);
    return match.slice(1);
  };
  const digits = (hex: string) => hex.slice(1).toUpperCase();
  const channels = (hex: string) =>
    [1, 3, 5].map((at) => String(Number.parseInt(hex.slice(at, at + 2), 16)));
  const swiftColor = (name: string) =>
    new RegExp(
      `${name} = Color\\(red: (\\d+) / 255, green: (\\d+) / 255, blue: (\\d+) / 255\\)`,
    );

  test.each([
    [Colors.primary, "PlayerAccentColor", "castConnectedTint", "brandTint"],
    [
      Colors.accent,
      "PlayerAccentTextColor",
      "accentTextTint",
      "brandForeground",
    ],
  ])("%s", (color, android, ios, liveActivity) => {
    expect(
      declared(
        PLAYER_ANDROID,
        new RegExp(`${android} = Color\\(0xFF([0-9A-F]{6})\\)`),
      ),
    ).toEqual([digits(color)]);
    expect(declared(PLAYER_IOS, swiftColor(ios))).toEqual(channels(color));
    expect(declared(LIVE_ACTIVITY, swiftColor(liveActivity))).toEqual(
      channels(color),
    );
  });
});
