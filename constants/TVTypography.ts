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
  display: 70,

  /** Episode series name, major headings */
  title: 42,

  /** Section headers (Cast, Technical Details, From this Series) */
  heading: 32,

  /** Overview, actor names, card titles, metadata */
  body: 40,

  /** Secondary text, labels, subtitles */
  callout: 26,
};

export type TVTypographyKey = keyof typeof TVTypography;

/** The room a line of text takes, in font sizes, also in taller scripts. */
export const TV_LINE_HEIGHT = 1.3;

// =============================================================================
// SCALING
// =============================================================================

const scaleMultipliers: Record<TVTypographyScale, number> = {
  [TVTypographyScale.Small]: 0.6,
  [TVTypographyScale.Default]: 0.7,
  [TVTypographyScale.Large]: 0.84,
  [TVTypographyScale.ExtraLarge]: 0.98,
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

/**
 * How much larger the text is than at the default size, for a box drawn to fit
 * it: 1 up to the default, so the box keeps its size for smaller text.
 */
export const useTVTextGrowth = (): number => {
  const scale = scaleMultipliers[useAtomValue(tvTypographyScaleAtom)] ?? 0;
  return Math.max(1, scale / scaleMultipliers[TVTypographyScale.Default]);
};
