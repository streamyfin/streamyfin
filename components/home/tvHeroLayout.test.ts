import { TVTypographyScale } from "@/utils/atoms/settings";
import * as scaleSizeModule from "@/utils/scaleSize";
import { getTVHeroLayout } from "./tvHeroLayout";

const SCREEN_HEIGHT = 1080;
const TOP_INSET = { ios: 157, android: 0 } as const;
// Where the tab bar ends, read on screenshots of both. On Android TV it grows
// with the display size.
const TAB_BAR_BOTTOM = {
  [TVTypographyScale.Small]: { ios: 114, android: 92 },
  [TVTypographyScale.Default]: { ios: 114, android: 94 },
  [TVTypographyScale.Large]: { ios: 114, android: 100 },
  [TVTypographyScale.ExtraLarge]: { ios: 114, android: 107 },
} as const;
// The least space that reads as one between the tabs and the title.
const CLEAR_GAP = 20;
const EVERY_SIZE = Object.values(TVTypographyScale).flatMap((scale) =>
  (["ios", "android"] as const).map((os) => [scale, os] as const),
);
// Read on a Google TV Streamer: a line is 78 points high for a size of 59, and
// 20 of them are blank above the capitals.
const LINE = { ios: 1.2, android: 1.34 } as const;
const BLANK_ABOVE_CAPITALS = { ios: 0, android: 0.34 } as const;

// The sizes the hooks give on a 1920x1080 screen.
const SIZES = {
  [TVTypographyScale.Small]: {
    heroHeight: 0.318,
    poster: 159,
    episode: 233,
    smallGap: 6,
    text: { display: 42, heading: 19, body: 24, callout: 16 },
  },
  [TVTypographyScale.Default]: {
    heroHeight: 0.378,
    poster: 189,
    episode: 277,
    smallGap: 8,
    text: { display: 49, heading: 22, body: 28, callout: 18 },
  },
  [TVTypographyScale.Large]: {
    heroHeight: 0.462,
    poster: 231,
    episode: 339,
    smallGap: 9,
    text: { display: 59, heading: 27, body: 34, callout: 22 },
  },
  [TVTypographyScale.ExtraLarge]: {
    heroHeight: 0.504,
    poster: 252,
    episode: 370,
    smallGap: 10,
    text: { display: 69, heading: 31, body: 39, callout: 25 },
  },
};

const layoutOf = (scale: TVTypographyScale, os: "ios" | "android") => {
  const { text, ...sizes } = SIZES[scale];
  return getTVHeroLayout({
    scale,
    os,
    windowHeight: SCREEN_HEIGHT,
    topInset: TOP_INSET[os],
    typography: text,
    ...sizes,
  });
};

/** Where an episode with a two line summary starts, the tallest text there is. */
const textTop = (scale: TVTypographyScale, os: "ios" | "android") => {
  const { text, episode, smallGap } = SIZES[scale];
  const layout = layoutOf(scale, os);
  const title = text.display * (LINE[os] - BLANK_ABOVE_CAPITALS[os]) + 12;
  const subtitle = text.body * LINE[os] + 12;
  const summary = text.body * 1.4 * 2 + 16;
  const facts = text.callout * LINE[os] + 6;
  const cards =
    layout.cardsBottom + (episode * 9) / 16 + smallGap * 2 + layout.textGap;
  return layout.height - cards - title - subtitle - summary - facts;
};

/** Where the posters of the first row end when the page opens. */
const postersBottom = (scale: TVTypographyScale, os: "ios" | "android") => {
  const { text, poster, smallGap } = SIZES[scale];
  const rowTitle = 24 + text.heading * LINE[os] + 20 + smallGap;
  return layoutOf(scale, os).height + rowTitle + poster * 1.5;
};

beforeEach(() => {
  jest.spyOn(scaleSizeModule, "scaleSize").mockImplementation((size) => size);
});
afterEach(() => jest.restoreAllMocks());

describe("the height of the TV Home hero", () => {
  test.each([
    [TVTypographyScale.Small, "ios", 0.318 * 1080 + 302],
    [TVTypographyScale.Default, "ios", 0.378 * 1080 + 302],
  ] as const)("stays what it was in %s on %s", (scale, os, height) => {
    const layout = layoutOf(scale, os);

    expect(layout.height).toBeCloseTo(height, 5);
    expect(layout.cardsBottom).toBe(40);
    expect(layout.textLeavesOnScroll).toBe(false);
  });

  test.each(EVERY_SIZE)(
    "leaves a clear space between the tabs and the title in %s on %s",
    (scale, os) => {
      expect(
        textTop(scale, os) - TAB_BAR_BOTTOM[scale][os],
      ).toBeGreaterThanOrEqual(CLEAR_GAP);
    },
  );

  test.each(["ios", "android"] as const)(
    "shows the first posters whole up to Large on %s",
    (os) => {
      for (const scale of [
        TVTypographyScale.Small,
        TVTypographyScale.Default,
        TVTypographyScale.Large,
      ]) {
        expect(postersBottom(scale, os)).toBeLessThanOrEqual(SCREEN_HEIGHT);
      }
    },
  );

  // Both do not fit: the text comes first, and a little of the posters is cut.
  test.each(["ios", "android"] as const)(
    "cuts little of the first posters in Extra large on %s",
    (os) => {
      expect(postersBottom(TVTypographyScale.ExtraLarge, os)).toBeLessThan(
        SCREEN_HEIGHT + 100,
      );
    },
  );
});
