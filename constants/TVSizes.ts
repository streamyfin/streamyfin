import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { Platform } from "react-native";
import { TV_DETAIL_POSTER_WIDTH_RATIO } from "@/constants/TVDetailLayout";
import {
  type ScaledTVTypography,
  tvTypographyScaleAtom,
} from "@/constants/TVTypography";
import { TVTypographyScale } from "@/utils/atoms/settings";
import { scaleSize } from "@/utils/scaleSize";

/**
 * TV Layout Sizes
 *
 * Unified constants for TV interface layout including posters, gaps, and padding.
 * Base values are designed for 1920x1080 and scaled to the actual viewport via
 * scaleSize(), then further adjusted by the user's tvTypographyScale setting.
 */

// =============================================================================
// BASE VALUES (at Default scale)
// =============================================================================

/**
 * Base poster widths in pixels.
 * Heights are calculated from aspect ratios.
 */
export const TVPosterSizes = {
  /** Portrait posters (movies, series) - 10:15 aspect ratio */
  poster: 200,

  /** Landscape posters (continue watching, thumbs, hero) - 16:9 aspect ratio */
  landscape: 313,

  /** Episode cards - 16:9 aspect ratio */
  episode: 293,
} as const;

/**
 * How close to the end of a TV grid that grows as it is scrolled, in points
 * at 1080p, the next page is asked for.
 */
export const TV_GRID_LOAD_MORE_DISTANCE = 600;

/** Fill the first TV row quickly and mount more posters in small batches. */
export const TVHorizontalListBatching = {
  initialNumToRender: 5,
  maxToRenderPerBatch: 3,
  windowSize: 5,
} as const;

/**
 * How long, in milliseconds, focus rests on a TV Home item before the backdrop
 * and the hero switch to its art, so moving along a row does not load the art
 * of every card it crosses.
 */
export const TV_BACKDROP_DEBOUNCE_MS = 300;

/** How long the TV Home backdrop takes to crossfade to the next item's art. */
export const TV_BACKDROP_CROSSFADE_MS = 500;

/**
 * Where Android TV's top tab bar ends, in points below the safe area. That bar
 * is drawn over the page with no background, so a page that scrolls text starts
 * its scroll area there (TVBelowTabBar).
 */
export const TV_TOP_TAB_BAR_CLEARANCE = 70;

/**
 * Base gap/spacing values in pixels.
 */
export const TVGaps = {
  /** Gap between items in horizontal lists */
  item: 16,

  /** Gap between sections vertically */
  section: 21,

  /** Small gap for tight layouts */
  small: 8,

  /** Large gap for spacious layouts */
  large: 32,
} as const;

/**
 * Base padding values in pixels.
 */
export const TVPadding = {
  /** Horizontal padding from screen edges (static — matches native search inset) */
  horizontal: 80,

  /** Padding to accommodate scale animations (1.05x) */
  scale: 13,

  /** Vertical padding for content areas */
  vertical: 16,
} as const;

/** Gap between Apple TV's tab bar and a page's content, at every display size. */
const TV_CONTENT_TOP_GAP = 24;

/** Height of a line of the system font, relative to its size. */
const TEXT_LINE_HEIGHT = 1.2;

/** Space in a line above the system font's capitals, relative to its size. */
const TEXT_CAPITAL_OFFSET = 0.25;

/**
 * From Apple TV's top inset to where a page's art or title starts. The tab bar
 * floats 46 below the screen's edge and ends 44 above the inset, so this leaves
 * the same 46 on both sides of it.
 */
const TV_EVEN_TAB_BAR_GAP = 2;

/** Android TV's inset does not cover its tab bar. */
const ANDROID_TV_DETAIL_TOP = 140;

/**
 * Where a detail page's logo and picture start, from the top of the screen:
 * level with each other, at the height that centers a portrait poster on the
 * screen. An episode's still starts there too, so the logo stays in place from
 * a series to its episodes. Never under the tab bar.
 */
export function getTVDetailTop(
  topInset: number,
  windowWidth: number,
  windowHeight: number,
): number {
  const posterHeight = windowWidth * TV_DETAIL_POSTER_WIDTH_RATIO * 1.5;
  const belowTabBar =
    topInset +
    scaleSize(
      Platform.OS === "ios" ? TV_EVEN_TAB_BAR_GAP : ANDROID_TV_DETAIL_TOP,
    );
  return Math.round(Math.max(belowTabBar, (windowHeight - posterHeight) / 2));
}

/**
 * Side margin of a detail page. Apple TV's inset is already this wide, so the
 * two are not added up: the page lines up with Home and the tab pages.
 */
export function getTVDetailSidePadding(sideInset: number): number {
  return Math.max(sideInset, scaleSize(TVPadding.horizontal));
}

/**
 * Pulls a text title up by the space its line has above the capitals, so it
 * starts where a logo does.
 */
export function getTVTitleOffset(typography: ScaledTVTypography): number {
  return -Math.round(typography.display * TEXT_CAPITAL_OFFSET);
}

/**
 * The TV Home hero, in points at 1080p. Its height is worked out from its
 * tallest content, a title with an episode line and a two line overview, so no
 * display size leaves an empty band under the tab bar or runs into it.
 */
export const TVHero = {
  textGap: 12,
  overviewLines: 2,
  overviewLineHeight: 1.4,
  overviewGap: 16,
  cardsGap: 20,
  bottom: 40,
} as const;

/** Height of the hero's title, and of the logo that can take its place. */
export function getTVHeroTitleHeight(typography: ScaledTVTypography): number {
  return Math.round(typography.display * TEXT_LINE_HEIGHT);
}

/** Where the hero's content starts, below the top safe area. */
export function getTVHeroTop(typography: ScaledTVTypography): number {
  // Apple TV's inset already covers its tab bar, Android TV's does not.
  if (Platform.OS !== "ios") return scaleSize(TV_TOP_TAB_BAR_CLEARANCE);
  return scaleSize(TV_EVEN_TAB_BAR_GAP) + getTVTitleOffset(typography);
}

/** Height of the hero's content, from its title to below its cards. */
export function getTVHeroContentHeight(
  sizes: ScaledTVSizes,
  typography: ScaledTVTypography,
): number {
  const text =
    getTVHeroTitleHeight(typography) +
    scaleSize(TVHero.textGap * 2 + TVHero.overviewGap) +
    typography.body *
      (TEXT_LINE_HEIGHT + TVHero.overviewLines * TVHero.overviewLineHeight) +
    typography.callout * TEXT_LINE_HEIGHT;
  return Math.round(text + getTVHeroCardsHeight(sizes));
}

/** Height of the hero's card row with the space above and below it. */
export function getTVHeroCardsHeight(sizes: ScaledTVSizes): number {
  return (
    scaleSize(TVHero.bottom + TVHero.cardsGap) +
    sizes.posters.episode * (9 / 16) +
    sizes.gaps.small * 2
  );
}

export function getTVContentTop(
  topInset: number,
  androidPadding = 100,
): number {
  if (!Platform.isTV) return topInset;

  return (
    topInset +
    (Platform.OS === "ios" ? scaleSize(TV_CONTENT_TOP_GAP) : androidPadding)
  );
}

/**
 * Animation and interaction values.
 */
export const TVAnimation = {
  /** Scale factor for focused items */
  focusScale: 1.05,
} as const;

// =============================================================================
// SCALING
// =============================================================================

/**
 * Scale multipliers for each typography scale level.
 * Applied to poster sizes and gaps.
 */
const sizeScaleMultipliers: Record<TVTypographyScale, number> = {
  [TVTypographyScale.Small]: 0.9,
  [TVTypographyScale.Default]: 1,
  [TVTypographyScale.Large]: 1.1,
  [TVTypographyScale.ExtraLarge]: 1.2,
};

// =============================================================================
// HOOKS
// =============================================================================

export type ScaledTVPosterSizes = {
  poster: number;
  landscape: number;
  episode: number;
};

export type ScaledTVGaps = {
  item: number;
  section: number;
  small: number;
  large: number;
};

export type ScaledTVPadding = {
  horizontal: number;
  scale: number;
  vertical: number;
};

export type ScaledTVSizes = {
  posters: ScaledTVPosterSizes;
  gaps: ScaledTVGaps;
  padding: ScaledTVPadding;
  animation: typeof TVAnimation;
};

/**
 * Hook that returns all scaled TV sizes based on user settings.
 *
 * @example
 * const sizes = useScaledTVSizes();
 * <View style={{ width: sizes.posters.poster, marginRight: sizes.gaps.item }}>
 */
export const useScaledTVSizes = (): ScaledTVSizes => {
  const tvTypographyScale = useAtomValue(tvTypographyScaleAtom);
  const scale =
    sizeScaleMultipliers[tvTypographyScale] ??
    sizeScaleMultipliers[TVTypographyScale.Default];

  return useMemo(
    () => ({
      posters: {
        poster: Math.round(scaleSize(TVPosterSizes.poster) * scale),
        landscape: Math.round(scaleSize(TVPosterSizes.landscape) * scale),
        episode: Math.round(scaleSize(TVPosterSizes.episode) * scale),
      },
      gaps: {
        item: Math.round(scaleSize(TVGaps.item) * scale),
        section: Math.round(scaleSize(TVGaps.section) * scale),
        small: Math.round(scaleSize(TVGaps.small) * scale),
        large: Math.round(scaleSize(TVGaps.large) * scale),
      },
      padding: {
        // Static: matches the native tvOS search bar inset, which is a fixed
        // point value and does not change with the typography scale setting.
        horizontal: TVPadding.horizontal,
        scale: Math.round(scaleSize(TVPadding.scale) * scale),
        vertical: Math.round(scaleSize(TVPadding.vertical) * scale),
      },
      animation: TVAnimation,
    }),
    [scale],
  );
};

/**
 * Hook that returns only scaled poster sizes.
 * Use this for backwards compatibility or when you only need poster sizes.
 */
export const useScaledTVPosterSizes = (): ScaledTVPosterSizes => {
  const sizes = useScaledTVSizes();
  return sizes.posters;
};

/**
 * Hook that returns only scaled gap sizes.
 */
export const useScaledTVGaps = (): ScaledTVGaps => {
  const sizes = useScaledTVSizes();
  return sizes.gaps;
};

/**
 * Hook that returns only scaled padding sizes.
 */
export const useScaledTVPadding = (): ScaledTVPadding => {
  const sizes = useScaledTVSizes();
  return sizes.padding;
};
