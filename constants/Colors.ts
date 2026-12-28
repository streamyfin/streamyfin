import type { SeerrStatusTone } from "@/utils/seerr/statusBadge";

export const Colors = {
  // Purple says something: a state (on, selected, playing, progress) or a thing
  // to press. An icon or a label that only decorates is white or grey.
  // See docs/conventions/colors.md.
  primary: "#9334E9",
  // The same, for text and thin icons, which the darker one leaves hard to read.
  primaryLightRGB: "rgb(192 132 252)",
  text: "#ECEDEE",
  background: "#151718",
  tint: "#fff",
  icon: "#9BA1A6",
  tabIconDefault: "#9BA1A6",
  // The LIVE badge of a Live TV program, on the cards and in the TV guide.
  live: "#EF4444",
};

/**
 * The settings switch: a white knob on the app's purple, on both platforms.
 * Android's own knob takes the system accent, a blue that read poorly on the
 * dark rows (#1017).
 */
export const SwitchColors = {
  thumb: "#FFFFFF",
  trackOn: Colors.primary,
  trackOff: "#3A3A44",
};

/**
 * Behind the content of a TV sheet or panel drawn over a page. Android TV does
 * not blur what is behind a BlurView, it only tints it: without a backing of
 * its own, the page shows through the sheet.
 */
export const TV_PANEL_BACKING = "rgba(18, 18, 20, 0.96)";

/** The placeholders a TV row or page draws in the shape of its content while it loads. */
export const TV_SKELETON = "#262626";

/**
 * What a Seerr status reads as wherever it is spelled out: available in
 * green, pending in amber, requested (approved and on its way) in indigo.
 */
export const SeerrStatusColors = {
  available: "#22c55e",
  pending: "#f59e0b",
  requested: "#818cf8",
} as const;

/** Seerr's badges (its Badge): each tone's fill, edge and text. */
export const SeerrBadgeColors = {
  primary: {
    background: "rgba(99, 102, 241, 0.8)",
    border: "#6366f1",
    text: "#e0e7ff",
  },
  success: {
    background: "rgba(34, 197, 94, 0.8)",
    border: "#22c55e",
    text: "#dcfce7",
  },
  warning: {
    background: "rgba(234, 179, 8, 0.8)",
    border: "#eab308",
    text: "#fef9c3",
  },
  danger: {
    background: "rgba(220, 38, 38, 0.8)",
    border: "#ef4444",
    text: "#fee2e2",
  },
} as const;

/** Seerr's request card: its surface, the fade over its backdrop, its text. */
export const SeerrCardColors = {
  surface: "#374151",
  fadeFrom: "rgba(31, 41, 55, 0.47)",
  fadeTo: "rgba(31, 41, 55, 1)",
  clear: "rgba(31, 41, 55, 0)",
  requester: "#d1d5db",
  label: "#9ca3af",
} as const;

/**
 * The notice an item page shows in place of Play when the item cannot be
 * played: Seerr's warning yellow, its fill lighter than the report issue
 * button's so the sentence on it stays readable.
 */
export const UnplayableNoticeColors = {
  background: "rgba(234, 179, 8, 0.15)",
  border: "rgba(250, 204, 21, 0.5)",
  icon: "#facc15",
} as const;

/** The report issue button of a Seerr page, Seerr's warning yellow. */
export const SeerrIssueColors = {
  background: "rgba(234, 179, 8, 0.5)",
  border: "#facc15",
  /** The TV button with the focus on it. */
  focused: "rgba(234, 179, 8, 0.8)",
} as const;

/** A sheet: its background, a group of rows, their lines, a field, its text. */
export const SheetColors = {
  background: "#171717",
  group: "#212121",
  separator: "#303030",
  field: "#262626",
  fieldSelected: "#4a4a4d",
  text: "#dcdde0",
  secondaryText: "#9ba1a6",
  idle: "#5a5a5a",
} as const;

/** The background of a page drawn under a parallax header (ParallaxPage). */
export const ParallaxPageColors = {
  background: "black",
  /** The background, see-through, for a fade into it. */
  clear: "rgba(0, 0, 0, 0)",
} as const;

/**
 * Seerr's status badge colours per tone (StatusBadgeMini), for the TV, which
 * draws with styles: the phone's badge (SeerrStatusIcon) has the same ones as
 * classes.
 */
export const SeerrStatusBadgeColors: Record<SeerrStatusTone, string> = {
  pending: "#eab308",
  processing: "#6366f1",
  partial: "#22c55e",
  available: Colors.primary,
  blocklisted: "#ef4444",
  request: "#16a34a",
};

/** Seerr's type badge over a poster: a film in blue, a series in purple. */
export const SeerrMediaBadgeColors = {
  movie: {
    background: "rgba(37, 99, 235, 0.9)",
    border: "rgba(96, 165, 250, 0.4)",
  },
  tv: {
    background: "rgba(147, 52, 233, 0.9)",
    border: "rgba(192, 132, 252, 0.4)",
  },
} as const;
