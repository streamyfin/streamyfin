import type { ColorValue } from "react-native";
import type { SeerrStatusTone } from "@/utils/seerr/statusBadge";

/**
 * The palette. Which token to use for what is in docs/conventions/colors.md.
 * `tailwind.config.js` holds the same colors under kebab-case names, and
 * `constants/Colors.test.ts` fails when the two differ.
 */
export const Colors = {
  /**
   * Brand color for fills: primary buttons, selection, progress, spinners. Never text.
   * Purple says something, a state or a thing to press.
   */
  primary: "#9334E9",
  /** The same purple for text and the thin icons beside it, on a dark surface. */
  accent: "#c084fc",

  /** Text and icons on a dark surface. */
  foreground: "#ECEDEE",
  /**
   * Text and icons a step under foreground: a TV control without the focus, text
   * over artwork.
   */
  foregroundSoft: "rgba(255, 255, 255, 0.8)",
  /** Secondary text, section headers, placeholders, inactive icons. */
  foregroundMuted: "#9CA3AF",
  /** Labels of disabled controls, chevrons, controls that are off, empty state icons. */
  foregroundDisabled: "#737373",

  /** Sheets, cards and panels. */
  surface: "#171717",
  /** Rows, inputs and anything sitting on a surface. */
  surfaceRaised: "#262626",
  /** A fill on a raised surface: a chip, an avatar, a selected segment. */
  surfaceHigh: "#404040",
  /** Separators and outlines. */
  outline: "#404040",

  /** Text and icons on a primary or danger fill. White fills, their borders and glows. */
  white: "#FFFFFF",
  /** Page background, text on white, shadows. */
  black: "#000000",

  /** Errors, destructive actions. */
  danger: "#ef4444",
  /** A danger fill with white text or an icon on it, such as a red button. */
  dangerDark: "#dc2626",
  /** Error text and icons on a dark surface, borders on a danger fill. */
  dangerLight: "#f87171",
  /** Success and available states. */
  success: "#22c55e",
  /** Success text on a dark surface, borders on a success fill. */
  successLight: "#4ade80",
  /** Warning fills and pending states. */
  warning: "#f59e0b",
  /** Warning text and icons, ratings, borders on a warning fill. */
  warningLight: "#fbbf24",
  /** Informational badges, processing states. */
  info: "#3b82f6",
  /** Info text on a dark surface, borders on an info fill. */
  infoLight: "#60a5fa",
  /** The favorite heart. */
  favorite: "#ec4899",

  white05: "rgba(255, 255, 255, 0.05)",
  white10: "rgba(255, 255, 255, 0.1)",
  white20: "rgba(255, 255, 255, 0.2)",
  white30: "rgba(255, 255, 255, 0.3)",
  white50: "rgba(255, 255, 255, 0.5)",
  white60: "rgba(255, 255, 255, 0.6)",
  white80: "rgba(255, 255, 255, 0.8)",
  black10: "rgba(0, 0, 0, 0.1)",
  black30: "rgba(0, 0, 0, 0.3)",
  black50: "rgba(0, 0, 0, 0.5)",
  black60: "rgba(0, 0, 0, 0.6)",
  black80: "rgba(0, 0, 0, 0.8)",

  primarySubtle: "rgba(147, 52, 233, 0.2)",
  dangerSubtle: "rgba(239, 68, 68, 0.2)",
  successSubtle: "rgba(34, 197, 94, 0.2)",
  warningSubtle: "rgba(245, 158, 11, 0.2)",
  infoSubtle: "rgba(59, 130, 246, 0.2)",
  /** The backing of a sheet drawn over a page. */
  surfaceTranslucent: "rgba(23, 23, 23, 0.9)",

  // Old names, at their old values, until every screen has moved to the tokens.
  /** @deprecated Use `accent`. */
  primaryLightRGB: "rgb(192 132 252)",
  /** @deprecated Use `foreground`. */
  text: "#ECEDEE",
  /** @deprecated Use `black` for a page, `surface` for a panel. */
  background: "#151718",
  /** @deprecated Use `white`. */
  tint: "#fff",
  /** @deprecated Use `foregroundMuted`. */
  icon: "#9BA1A6",
  /** @deprecated Use `foregroundMuted`. */
  tabIconDefault: "#9BA1A6",
  /** @deprecated Use `danger`. The LIVE badge of a Live TV program. */
  live: "#EF4444",
} as const satisfies Record<string, ColorValue>;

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

export type SeerrStatusColor =
  (typeof SeerrStatusColors)[keyof typeof SeerrStatusColors];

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
  background: Colors.surface,
  group: Colors.surfaceRaised,
  separator: Colors.outline,
  field: Colors.surfaceRaised,
  fieldSelected: Colors.surfaceHigh,
  text: Colors.foreground,
  secondaryText: Colors.foregroundMuted,
  idle: Colors.foregroundDisabled,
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
