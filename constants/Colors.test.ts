import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "@/utils/remotePlayer/remoteTint";
import { Colors } from "./Colors";

/**
 * Tailwind writes these as an opacity: `white/10` for `white10`. It takes any
 * whole number, so they need nothing in the theme.
 */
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

/** The colors a stylesheet gives the theme, by class name. */
const colorsIn = (css: string) =>
  Object.fromEntries(
    Array.from(
      css
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .matchAll(/^\s*--color-([\w-]+):\s*([^;]+);/gm),
      ([, name, value]) => [name, value.toLowerCase()],
    ),
  );

const themeColors = colorsIn(
  readFileSync(join(__dirname, "../global.css"), "utf8"),
);

describe("the palette", () => {
  test("Tailwind has every token, with the same value", () => {
    const expected = Object.fromEntries(
      Object.entries(Colors)
        // The translucent ones are opacities, and the old names have no class.
        .filter(([name]) => !TRANSLUCENT.test(name) && !NO_CLASS.has(name))
        .map(([name, value]) => [kebab(name), value.toLowerCase()]),
    );

    expect(themeColors).toMatchObject(expected);
  });

  test("a color in a comment is not in the theme", () => {
    const css = `@theme {
      /* Off for now:
      --color-primary: #9334e9;
      */
      --color-accent: #C084FC;
    }`;

    expect(colorsIn(css)).toEqual({ accent: "#c084fc" });
  });

  // The class says the opacity in its name: white10 has to be 10%.
  test("every translucent white and black has the opacity of its name", () => {
    const wrong = Object.entries(Colors).filter(([name, value]) => {
      const step = TRANSLUCENT.exec(name)?.[1];
      return step && !value.endsWith(`, ${Number(step) / 100})`);
    });

    expect(wrong).toEqual([]);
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
