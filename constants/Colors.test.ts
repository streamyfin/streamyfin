import resolveConfig from "tailwindcss/resolveConfig";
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
