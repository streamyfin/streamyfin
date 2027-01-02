/**
 * The icon vocabulary for native headers.
 *
 * Headers used to mix Feather (thin, geometric, uniform stroke) with Ionicons
 * (rounded, heavier, optical-size tuned), sometimes in the same row — which is
 * why six icons side by side never looked like a set.
 *
 * `SymbolView` resolves one name per platform to that platform's own icon
 * system: SF Symbols on iOS, Material Symbols on Android. Each is internally
 * consistent by construction, and the iOS side matches the SF Symbols the tab
 * bar already uses. The Android font ships bundled with `expo-symbols`, so
 * nothing is fetched at runtime and offline mode is unaffected.
 *
 * Deployment target is iOS 16.4, so every SF Symbol here must exist in iOS 16
 * or earlier — a symbol added later renders as a blank box on older devices.
 */

import { Feather, Ionicons } from "@expo/vector-icons";
import { SymbolView } from "expo-symbols";
import { Platform, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { HEADER_ICON_SIZE } from "./HeaderButton";

/**
 * Names are semantic rather than visual, so swapping a glyph is a one-line
 * change here instead of a hunt through call sites. Pairs ending in a past
 * tense (`favorited`, `watchlisted`, `played`) are the "on" state of a toggle.
 */
const HEADER_ICONS = {
  // No `ios` entry on purpose: Cast is a Google mark, so SF Symbols has no
  // equivalent, and every near-miss reads as something else — `airplayvideo` is
  // AirPlay, which the output sheet offers separately. iOS falls back to the
  // Feather glyph below; Android has the real mark in Material Symbols.
  cast: { android: "cast" },
  castConnected: { android: "cast_connected" },
  sessions: { ios: "play.circle", android: "play_circle" },
  settings: { ios: "gearshape", android: "settings" },
  // `downloaded` is the filled counterpart of `downloads`, not a checkmark —
  // the state being shown is "this is downloaded", and a tick reads as "done"
  // (a finished transfer) rather than as a property of the item.
  downloads: { ios: "arrow.down.circle", android: "download" },
  downloaded: {
    ios: "arrow.down.circle.fill",
    android: "download_for_offline",
  },
  queued: { ios: "hourglass", android: "hourglass" },
  remoteSession: { ios: "play.rectangle", android: "personal_video" },
  played: { ios: "checkmark.circle.fill", android: "check_circle" },
  unplayed: { ios: "checkmark.circle", android: "check_circle" },
  favorited: { ios: "heart.fill", android: "favorite" },
  favorite: { ios: "heart", android: "favorite_border" },
  watchlisted: { ios: "bookmark.fill", android: "bookmark" },
  watchlist: { ios: "bookmark", android: "bookmark_border" },
  more: { ios: "ellipsis", android: "more_vert" },
  add: { ios: "plus", android: "add" },
  edit: { ios: "pencil", android: "edit" },
  delete: { ios: "trash", android: "delete" },
  trailer: { ios: "film", android: "movie" },
  play: { ios: "play.fill", android: "play_arrow" },
  shuffle: { ios: "shuffle", android: "shuffle" },
  back: { ios: "chevron.backward", android: "chevron_backward" },
  // The arrow Android draws in a header by itself.
  backArrow: { ios: "chevron.backward", android: "arrow_back" },
} as const;

export type HeaderIconName = keyof typeof HEADER_ICONS;

/**
 * Glyphs for entries above that omit a platform, drawn from Feather instead.
 *
 * `SymbolView` renders `fallback` whenever the current platform has no name, so
 * this covers the gaps rather than forcing a bad symbol match. Keep it as short
 * as possible — it is the one place a header steps outside the platform's own
 * icon system.
 */
const FALLBACK_GLYPHS: Partial<
  Record<HeaderIconName, keyof typeof Feather.glyphMap>
> = {
  cast: "cast",
  castConnected: "cast",
};

/**
 * The purple of a header icon that says something is on. Android's buttons are
 * grey, where the brand color of a fill is too dark for an icon (2.8 to 1).
 */
export const HEADER_ON_TINT =
  Platform.OS === "android" && !Platform.isTV ? Colors.accent : Colors.primary;

/** The disc's share of the icon, the same as the circle in `check_circle`. */
const PLAYED_DISC_SCALE = 20 / 24;
/** The check's share of the disc, as on a watched series' poster. */
const PLAYED_CHECK_SCALE = 0.65;

/**
 * Android's watched icon. The bundled Material font only has outlines, so
 * `check_circle` tinted purple is a thin dark ring that disappears on a dark
 * picture. This is the filled one iOS has: a disc in the tint, a white check.
 */
const PlayedDisc: React.FC<{ size: number; color: string }> = ({
  size,
  color,
}) => {
  const disc = Math.round(size * PLAYED_DISC_SCALE);
  return (
    <View
      testID='played-disc'
      style={{
        width: disc,
        height: disc,
        // The icon's own box, so the buttons beside it stay where they are.
        margin: (size - disc) / 2,
        borderRadius: disc / 2,
        backgroundColor: color,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Ionicons
        name='checkmark'
        size={Math.round(disc * PLAYED_CHECK_SCALE)}
        color={Colors.white}
      />
    </View>
  );
};

interface Props {
  name: HeaderIconName;
  /** Defaults to white; pass a colour to signal a toggle's "on" state. */
  tintColor?: string;
  /** Only override for icons rendered outside a header. */
  size?: number;
}

export const HeaderIcon: React.FC<Props> = ({
  name,
  tintColor = "white",
  size = HEADER_ICON_SIZE,
}) => {
  if (name === "played" && Platform.OS === "android") {
    return <PlayedDisc size={size} color={tintColor} />;
  }

  // The bundled font has the outline only, for a favorite too.
  if (name === "favorited" && Platform.OS === "android") {
    return <Ionicons name='heart' size={size} color={tintColor} />;
  }

  const fallbackGlyph = FALLBACK_GLYPHS[name];

  return (
    <SymbolView
      name={HEADER_ICONS[name]}
      size={size}
      tintColor={tintColor}
      resizeMode='scaleAspectFit'
      fallback={
        fallbackGlyph ? (
          <Feather name={fallbackGlyph} size={size} color={tintColor} />
        ) : undefined
      }
    />
  );
};
