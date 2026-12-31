import {
  REMOTE_PLAYER_ACCENT,
  REMOTE_TINT_BOTTOM_TONE,
  REMOTE_TINT_NEUTRAL,
  REMOTE_TINT_TOP_TONE,
} from "@/constants/RemotePlayer";
import {
  TINTED_BUTTON_MAX_CHROMA,
  TINTED_BUTTON_TONE,
} from "@/constants/TintedPage";
import {
  contrastRatio,
  lchOf,
  remoteTint,
  tintedButtonColor,
} from "./remoteTint";

// A tone is reached up to what rounding to 8-bit channels moves it; a hue, up to what it moves at the low chroma a
// tone of 10 leaves some hues.
const TONE_TOLERANCE = 1;
const HUE_TOLERANCE_DEG = 6;
const READABLE = 4.5;

const hueGap = (a: number, b: number): number => {
  const gap = Math.abs(a - b) % 360;
  return Math.min(gap, 360 - gap);
};

/** The fully saturated sRGB color of a hue, HSL(hue, 100 %, 50 %). */
const saturated = (hue: number): string => {
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    const value = 0.5 - 0.5 * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
};

const expectTonesAndHue = (color: string) => {
  const source = lchOf(color);
  const tint = remoteTint(color);
  const top = lchOf(tint.top);
  const bottom = lchOf(tint.bottom);
  expect(source).not.toBeNull();
  expect(Math.abs(top!.l - REMOTE_TINT_TOP_TONE)).toBeLessThanOrEqual(
    TONE_TOLERANCE,
  );
  expect(Math.abs(bottom!.l - REMOTE_TINT_BOTTOM_TONE)).toBeLessThanOrEqual(
    TONE_TOLERANCE,
  );
  expect(hueGap(top!.h, source!.h)).toBeLessThanOrEqual(HUE_TOLERANCE_DEG);
  expect(hueGap(bottom!.h, source!.h)).toBeLessThanOrEqual(HUE_TOLERANCE_DEG);
  return { tint, top: top!, bottom: bottom! };
};

describe("remoteTint", () => {
  test("a blue poster gives tone 20 on top and tone 10 below, same hue", () => {
    const { tint } = expectTonesAndHue("#5AA2C4");
    expect(tint.accent).toBe(REMOTE_PLAYER_ACCENT);
  });

  test("an orange poster keeps its hue", () => {
    expectTonesAndHue("#D9822B");
  });

  test("a pale yellow poster is brought down to the same tones", () => {
    const { top } = expectTonesAndHue("#F2E6A7");
    // Brought into the gamut at tone 20, not left grey.
    expect(top.c).toBeGreaterThan(0);
  });

  test("a black and white poster gets the neutral", () => {
    const neutral = { ...REMOTE_TINT_NEUTRAL, accent: REMOTE_PLAYER_ACCENT };
    expect(remoteTint("#808080")).toEqual(neutral);
    expect(remoteTint(null)).toEqual(neutral);
    expect(remoteTint(undefined)).toEqual(neutral);
    // The extraction library's own fallback, and what is not a color at all.
    expect(remoteTint("#fff")).toEqual(neutral);
    expect(remoteTint("not a color")).toEqual(neutral);
    // The neutral stands at the same two tones.
    expect(
      Math.abs(lchOf(REMOTE_TINT_NEUTRAL.top)!.l - REMOTE_TINT_TOP_TONE),
    ).toBeLessThanOrEqual(TONE_TOLERANCE);
    expect(
      Math.abs(lchOf(REMOTE_TINT_NEUTRAL.bottom)!.l - REMOTE_TINT_BOTTOM_TONE),
    ).toBeLessThanOrEqual(TONE_TOLERANCE);
  });

  test("white text reads on every hue", () => {
    for (let hue = 0; hue < 360; hue++) {
      const { top } = remoteTint(saturated(hue));
      expect(contrastRatio("#FFFFFF", top)).toBeGreaterThanOrEqual(READABLE);
    }
  });

  test("the accent reads on every hue", () => {
    for (let hue = 0; hue < 360; hue++) {
      const { top, accent } = remoteTint(saturated(hue));
      expect(contrastRatio(accent, top)).toBeGreaterThanOrEqual(READABLE);
    }
  });
});

// The mini player asks for its own tones, lighter than the screen's: it lies
// against a black page.
describe("remoteTint at given tones", () => {
  const tones = { top: 25, bottom: 15 };

  test.each([
    ["the color", "#3366CC", "#3366CC"],
    ["the neutral, with no color", null, REMOTE_TINT_NEUTRAL.top],
    ["the neutral, with a grey one", "#808080", REMOTE_TINT_NEUTRAL.top],
  ])("keeps the hue of %s", (_label, color, hueOf) => {
    const tint = remoteTint(color, tones);
    const hue = lchOf(hueOf)!.h;
    for (const [shade, tone] of [
      [tint.top, tones.top],
      [tint.bottom, tones.bottom],
    ] as const) {
      expect(Math.abs(lchOf(shade)!.l - tone)).toBeLessThanOrEqual(0.5);
      expect(hueGap(lchOf(shade)!.h, hue)).toBeLessThanOrEqual(2);
    }
  });

  test("white text and the accent read on every hue", () => {
    for (let hue = 0; hue < 360; hue += 30) {
      const { top, accent } = remoteTint(saturated(hue), tones);
      expect(contrastRatio("#FFFFFF", top)).toBeGreaterThanOrEqual(READABLE);
      expect(contrastRatio(accent, top)).toBeGreaterThanOrEqual(READABLE);
    }
  });
});

describe("contrastRatio", () => {
  test("is WCAG's, either way round", () => {
    expect(contrastRatio("#FFFFFF", "#000000")).toBeCloseTo(21, 5);
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#777777")).toBeCloseTo(1, 5);
  });
});

describe("tintedButtonColor", () => {
  test.each([0, 60, 120, 180, 240, 300])(
    "hue %d: a light tint that black text reads on",
    (hue) => {
      const color = tintedButtonColor(saturated(hue));
      const lch = lchOf(color);
      expect(Math.abs((lch?.l ?? 0) - TINTED_BUTTON_TONE)).toBeLessThan(
        TONE_TOLERANCE,
      );
      expect(lch?.c).toBeLessThan(TINTED_BUTTON_MAX_CHROMA + 1);
      expect(contrastRatio(color, "#000000")).toBeGreaterThan(READABLE);
    },
  );

  test("is a near white without a color to take", () => {
    expect(lchOf(tintedButtonColor(null))?.c).toBeLessThan(1);
  });
});
