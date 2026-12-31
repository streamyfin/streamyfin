import type { ScaledTVTypography } from "@/constants/TVTypography";
import { TVTypographyScale } from "@/utils/atoms/settings";
import { scaleSize } from "@/utils/scaleSize";

// Everything here is in points at 1080p, before scaleSize().

/** Between two rows of the TV Home, and between the hero and the first one. */
export const TV_HOME_SECTION_GAP = 24;
/** Under the title of a TV Home row. */
export const TV_HOME_ROW_TITLE_GAP = 20;
/** Clears the tab bar above the hero's text. */
const HERO_TOP_PADDING = 145;
/** Where the tab bar ends, from the top of the screen on Apple TV, from the top inset on Android TV. */
const TAB_BAR_BOTTOM = { ios: 114, android: 100 } as const;
/** Between the tab bar and the title. Apple TV's bar already leaves some. */
const TAB_BAR_GAP = { ios: 0, android: 12 } as const;

/** Under the hero's cards. The larger sizes have no room to spare. */
const CARDS_BOTTOM = 40;
const CARDS_BOTTOM_LARGE = 20;
/** Between the hero's text and its cards. */
export const TV_HERO_TEXT_GAP = 20;
/** Under each line of the hero's text. */
export const TV_HERO_TITLE_GAP = 12;
export const TV_HERO_SUMMARY_GAP = 16;
export const TV_HERO_SUMMARY_LINES = 2;
export const TV_HERO_SUMMARY_LINE_HEIGHT = 1.4;
/** The border and padding of the age rating, around its text. */
const RATING_FRAME = 6;
/** Height of a line of the system font over its font size, rounded up. */
const LINE_HEIGHT = { ios: 1.2, android: 1.34 } as const;
/** The part of it Android leaves blank above the capitals. */
const BLANK_ABOVE_CAPITALS = { ios: 0, android: 0.34 } as const;

/** How far the page scrolls before the hero's text is gone from under the tabs. */
export const TV_HERO_TEXT_FADE_DISTANCE = 24;

/** The sizes whose posters take most of the screen, where the Home makes room. */
export const isLargeTVHome = (scale: TVTypographyScale) =>
  scale === TVTypographyScale.Large || scale === TVTypographyScale.ExtraLarge;

interface TVHeroLayoutInput {
  scale: TVTypographyScale;
  os: "ios" | "android";
  windowHeight: number;
  topInset: number;
  /** Share of the screen, see TVPadding.heroHeight. */
  heroHeight: number;
  typography: Omit<ScaledTVTypography, "title">;
  /** Scaled widths of a poster and of a hero card. */
  poster: number;
  episode: number;
  smallGap: number;
}

/**
 * The TV Home hero. Small and Default give it a share of the screen. In the
 * larger sizes that share pushed the first row off the screen, so there it
 * takes what the first posters leave, and never less than its own text needs
 * to start below the tabs: in Extra large both do not fit.
 */
export const getTVHeroLayout = ({
  scale,
  os,
  windowHeight,
  topInset,
  heroHeight,
  typography,
  poster,
  episode,
  smallGap,
}: TVHeroLayoutInput) => {
  const share =
    windowHeight * heroHeight + topInset + scaleSize(HERO_TOP_PADDING);
  if (!isLargeTVHome(scale)) {
    return {
      height: share,
      cardsBottom: scaleSize(CARDS_BOTTOM),
      textLeavesOnScroll: false,
    };
  }

  const lineHeight = LINE_HEIGHT[os];
  // Two gaps: an empty row above the first one leaves its own.
  const firstRow =
    scaleSize(TV_HOME_SECTION_GAP) * 2 +
    typography.heading * lineHeight +
    scaleSize(TV_HOME_ROW_TITLE_GAP) +
    smallGap +
    poster * 1.5;

  const cardsBottom = scaleSize(CARDS_BOTTOM_LARGE);
  const cards =
    cardsBottom +
    (episode * 9) / 16 +
    smallGap * 2 +
    scaleSize(TV_HERO_TEXT_GAP);
  // An episode with a full summary: title, episode, summary, facts.
  const text =
    typography.display * (lineHeight - BLANK_ABOVE_CAPITALS[os]) +
    typography.body * lineHeight +
    scaleSize(TV_HERO_TITLE_GAP) * 2 +
    typography.body * TV_HERO_SUMMARY_LINE_HEIGHT * TV_HERO_SUMMARY_LINES +
    scaleSize(TV_HERO_SUMMARY_GAP) +
    typography.callout * lineHeight +
    scaleSize(RATING_FRAME);
  const tabBarBottom =
    scaleSize(TAB_BAR_BOTTOM[os] + TAB_BAR_GAP[os]) +
    (os === "android" ? topInset : 0);

  return {
    height: Math.min(
      share,
      Math.max(windowHeight - firstRow, Math.ceil(tabBarBottom + text + cards)),
    ),
    cardsBottom,
    textLeavesOnScroll: true,
  };
};
