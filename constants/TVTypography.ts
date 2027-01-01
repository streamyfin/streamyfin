import { useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import { useMemo } from "react";
import {
  effectiveSettingsAtom,
  TVTypographyScale,
} from "@/utils/atoms/settings";
import { scaleSize } from "@/utils/scaleSize";

/**
 * TV Typography Scale
 *
 * Consistent text sizes for TV interface components.
 * Base values are designed for 1920x1080 and scaled to the actual viewport via
 * scaleSize(), then further adjusted by the user's tvTypographyScale setting.
 */

// =============================================================================
// BASE VALUES (at Default scale)
// =============================================================================

export const TVTypography = {
  /** Hero titles, movie/show names */
  display: 51,

  /** Episode series name, major headings */
  title: 32,

  /** Section headers (Cast, Technical Details, From this Series) */
  heading: 32,

  /** Overview, actor names, card titles, metadata */
  body: 28,

  /** Secondary text, labels, subtitles */
  callout: 23,
};

export type TVTypographyKey = keyof typeof TVTypography;

/** The room a line of text takes, in font sizes, also in taller scripts. */
export const TV_LINE_HEIGHT = 1.3;

// =============================================================================
// SCALING
// =============================================================================

/** Text steps faster than TVSizes' posters: more text, not fewer posters. */
const scaleMultipliers: Record<TVTypographyScale, number> = {
  [TVTypographyScale.Small]: 0.9,
  [TVTypographyScale.Default]: 1,
  [TVTypographyScale.Large]: 1.15,
  [TVTypographyScale.ExtraLarge]: 1.3,
};

// =============================================================================
// HOOKS
// =============================================================================

export type ScaledTVTypography = {
  display: number;
  title: number;
  heading: number;
  body: number;
  callout: number;
};

// Subscribe only to the scale: useSettings() would re-render consumers on
// every change to any setting (plugin refresh included).
export const tvTypographyScaleAtom = selectAtom(
  effectiveSettingsAtom,
  (settings) => settings.tvTypographyScale,
);

/**
 * Hook that returns scaled TV typography values based on user settings.
 * Use this instead of the static TVTypography constant for dynamic scaling.
 */
export const useScaledTVTypography = (): ScaledTVTypography => {
  const tvTypographyScale = useAtomValue(tvTypographyScaleAtom);
  const scale =
    scaleMultipliers[tvTypographyScale] ??
    scaleMultipliers[TVTypographyScale.Default];

  return useMemo(
    () => ({
      display: Math.round(scaleSize(TVTypography.display) * scale),
      title: Math.round(scaleSize(TVTypography.title) * scale),
      heading: Math.round(scaleSize(TVTypography.heading) * scale),
      body: Math.round(scaleSize(TVTypography.body) * scale),
      callout: Math.round(scaleSize(TVTypography.callout) * scale),
    }),
    [scale],
  );
};

/** The callout size that boxes holding text are drawn for, at 1080p. */
const TV_BOX_TEXT_SIZE = 18;

/**
 * How much larger the text is than a box was drawn for, so the box grows with
 * it: multiply the box's scaleSize() by this. Never below 1.
 */
export const useTVTextGrowth = (): number => {
  const scale =
    scaleMultipliers[useAtomValue(tvTypographyScaleAtom)] ??
    scaleMultipliers[TVTypographyScale.Default];
  return Math.max(1, (TVTypography.callout * scale) / TV_BOX_TEXT_SIZE);
};
