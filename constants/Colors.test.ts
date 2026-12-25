import resolveConfig from "tailwindcss/resolveConfig";
import tailwindConfig from "../tailwind.config";
import { Colors } from "./Colors";

/** Tailwind has these itself: `white`, and `white/10` for `white10`. */
const TAILWIND_OWN = /^(white|black)(\d\d)?$/;
/** Names from before the palette, which no class uses. */
const OLDER_NAMES = [
  "primaryRGB",
  "primaryLightRGB",
  "text",
  "background",
  "tint",
  "icon",
  "tabIconDefault",
  "tabIconSelected",
  "live",
];

const kebab = (name: string) =>
  name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** `{ danger: { DEFAULT, light } }` as `{ danger, "danger-light" }`. */
const flatten = (colors: Record<string, string | Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(colors).flatMap(([name, value]) =>
      typeof value === "string"
        ? [[name, value]]
        : Object.entries(value).map(([shade, color]) => [
            shade === "DEFAULT" ? name : `${name}-${shade}`,
            color,
          ]),
    ),
  );

describe("the palette", () => {
  test("Tailwind has every token, with the same value", () => {
    const expected = Object.fromEntries(
      Object.entries(Colors)
        .filter(
          ([name]) => !TAILWIND_OWN.test(name) && !OLDER_NAMES.includes(name),
        )
        .map(([name, value]) => [kebab(name), value]),
    );

    const colors = tailwindConfig.theme?.extend?.colors as Parameters<
      typeof flatten
    >[0];

    expect(flatten(colors)).toEqual(expected);
  });

  test("every translucent white and black has its Tailwind opacity", () => {
    const { opacity } = resolveConfig(tailwindConfig).theme as {
      opacity: Record<string, string>;
    };
    const steps = Object.keys(Colors)
      .map((name) => TAILWIND_OWN.exec(name)?.[2])
      .filter((step) => step !== undefined)
      .map((step) => String(Number(step)));

    expect(steps.filter((step) => !(step in opacity))).toEqual([]);
  });
});
