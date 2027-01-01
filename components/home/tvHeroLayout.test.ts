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
const BLANK_ABOVE_CAPITALS = { ios: 0.25, android: 0.34 } as const;

// The sizes the hooks give on a 1920x1080 screen.
const SIZES = {
  [TVTypographyScale.Small]: {
    poster: 180,
    episode: 264,
    smallGap: 7,
    text: { display: 46, heading: 29, body: 25, callout: 21 },
  },
  [TVTypographyScale.Default]: {
    poster: 200,
    episode: 293,
    smallGap: 8,
    text: { display: 51, heading: 32, body: 28, callout: 23 },
  },
  [TVTypographyScale.Large]: {
    poster: 220,
    episode: 322,
    smallGap: 9,
    text: { display: 59, heading: 37, body: 32, callout: 26 },
  },
  [TVTypographyScale.ExtraLarge]: {
    poster: 240,
    episode: 352,
    smallGap: 10,
    text: { display: 66, heading: 42, body: 36, callout: 30 },
  },
};

const layoutOf = (scale: TVTypographyScale, os: "ios" | "android") => {
  const { text, episode, smallGap } = SIZES[scale];
  return getTVHeroLayout({
    scale,
    os,
    topInset: TOP_INSET[os],
    typography: text,
    episode,
    smallGap,
  });
};

/** Where the capitals of an episode with a two line summary start, the tallest text there is. */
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
  // Apple TV's tab bar floats this far below the top of the screen.
  test.each(Object.values(TVTypographyScale))(
    "leaves as much under Apple TV's tab bar as above it in %s",
    (scale) => {
      const gap = textTop(scale, "ios") - TAB_BAR_BOTTOM[scale].ios;
      expect(Math.abs(gap - 46)).toBeLessThanOrEqual(2);
    },
  );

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
