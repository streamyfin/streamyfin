import {
  TAB_CAPSULE_CASE_CHROME,
  TAB_CAPSULE_END_CHROME,
  TAB_CAPSULE_SIDE_ROOM,
  TAB_CAPSULE_SPARE,
  TAB_LABEL_MAX_UNITS,
  TAB_LABEL_NBSP_WIDTH,
  TAB_LABEL_UNIT_WIDTH,
} from "@/constants/TabBar";

/** Ideographs, kana, hangul and the full width forms. */
const WIDE_SIGN =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;

/** The signs of a label, a wide one of East Asia counting for two. */
export const tabLabelUnits = (label: string): number =>
  [...label].reduce((units, sign) => units + (WIDE_SIGN.test(sign) ? 2 : 1), 0);

/**
 * How many unbreakable spaces go on each side of the tab capsule's labels for
 * it to fill a bar of `barWidth`. Zero leaves the capsule at its own width.
 */
export const tabLabelPad = ({
  barWidth,
  labels,
}: {
  barWidth: number;
  labels: string[];
}): number => {
  const widest = Math.max(...labels.map(tabLabelUnits));
  if (labels.length === 0 || widest > TAB_LABEL_MAX_UNITS) return 0;
  const room = barWidth - TAB_CAPSULE_SIDE_ROOM - TAB_CAPSULE_SPARE;
  const caseRoom =
    (room - TAB_CAPSULE_END_CHROME) / labels.length - TAB_CAPSULE_CASE_CHROME;
  const pad = Math.floor(
    (caseRoom - widest * TAB_LABEL_UNIT_WIDTH) / (2 * TAB_LABEL_NBSP_WIDTH),
  );
  return Math.max(0, pad);
};

export const padTabLabel = (label: string, pad: number): string => {
  if (pad === 0) return label;
  const spaces = "\u00a0".repeat(pad);
  // The mark has every label start left to right: iOS does not count the spaces
  // at the end of an Arabic or Hebrew line, and the word would leave its icon.
  return `\u200e${spaces}${label}${spaces}`;
};
