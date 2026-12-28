import resolveConfig from "tailwindcss/resolveConfig";
import { contrastRatio } from "@/utils/remotePlayer/remoteTint";
import tailwindConfig from "../tailwind.config";
import { Colors } from "./Colors";

/** Tailwind writes these as an opacity: `white/10` for `white10`. */
const TRANSLUCENT = /^(?:white|black)(\d\d)$/;
const NO_CLASS = new Set([
  "primaryLightRGB",
  "text",
  "background",
  "tint",
  "icon",
  "tabIconDefault",
  "live",
]);
const kebab = (name: string) =>
  name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

describe("the palette", () => {
  test("Tailwind has every token, with the same value", () => {
    const expected = Object.fromEntries(
      Object.entries(Colors)
        // The translucent ones are opacities, and the old names have no class.
        .filter(([name]) => !TRANSLUCENT.test(name) && !NO_CLASS.has(name))
        .map(([name, value]) => [kebab(name), value]),
    );

    expect(tailwindConfig.theme?.extend?.colors).toMatchObject(expected);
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
