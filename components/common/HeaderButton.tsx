/**
 * Primitives for anything mounted in a native stack header.
 *
 * `headerLeft`/`headerRight` elements are not laid out by React Native — they
 * are handed to the platform as bar button custom views (iOS:
 * `UIBarButtonItem(customView:)`; Android: a `Gravity.START`/`Gravity.END`
 * child of the Toolbar). The platform positions that view against the bar
 * margin, and on iOS 26 it also draws the shared-background glass pill around
 * it. Both hug the content, so the element's own box is what sets the visual
 * inset. Screens used to set that inset ad hoc — `px-2` here, `p-2` there,
 * `pl-1.5`, `mr-4`, nothing at all — which is exactly why no two headers lined
 * up.
 *
 * The rule here: no margins anywhere, and all spacing owned by
 * `HeaderButtonGroup` — the end insets and the gap between neighbours. Buttons
 * themselves sit flush, with one exception: a lone text button opts back into
 * the inset via `variant="text"`, because bare letters against the pill's glass
 * edge read as a bug where a bare glyph does not.
 */

import { Children, type PropsWithChildren } from "react";
import {
  Platform,
  type StyleProp,
  View,
  type ViewProps,
  type ViewStyle,
} from "react-native";
// Gesture Handler 3 renamed its 2.x Pressable to LegacyPressable. The header
// buttons keep it: the macOS Catalyst fix relies on its native press handling.
import {
  LegacyPressable as Pressable,
  type LegacyPressableProps as PressableProps,
} from "react-native-gesture-handler";
import { Colors } from "@/constants/Colors";
import {
  HEADER_FILL,
  HEADER_RIPPLE_ALPHA,
  HEADER_TOUCH_TARGET,
} from "@/constants/Header";
import { withAlpha } from "@/utils/color";

/**
 * Render every header icon at this size. Icon fonts share a common em square,
 * so equally-sized glyphs line up across icon sets (Feather, Ionicons, …).
 */
export const HEADER_ICON_SIZE = 24;

/**
 * End padding inside a `HeaderButtonGroup`, and inside a lone `variant="text"`
 * button.
 *
 * On iOS 26 the pill hugs whichever of those it wraps, and with zero inset the
 * content sits hard against the glass edge. A lone icon is the one case that
 * gets none of this: a glyph carries whitespace inside its em square, and
 * padding a pill drawn around a single glyph just makes it wide for no reason.
 */
const HEADER_INSET = 8;

/** UIKit's spacing between adjacent bar button items. */
const HEADER_BUTTON_GAP = 16;

/** Grows the icon box to the 44pt minimum touch target from Apple's HIG. */
const HEADER_HIT_SLOP = 10;

/** Grows a fill to the touch target around it, which ends where the next one's starts. */
const filledHitSlop = (width: number) => {
  const beside = (HEADER_TOUCH_TARGET - width) / 2;
  const above = (HEADER_TOUCH_TARGET - HEADER_FILL.height) / 2;
  return { left: beside, right: beside, top: above, bottom: above };
};

/**
 * The fill behind a header button on Android, as large as the button: its
 * header is clear, and white glyphs would be lost on what passes under them.
 * Nothing on iOS, which draws its glass, nor on a TV.
 *
 * React Navigation renders the Android title as a *sibling inside* the
 * headerLeft view, and react-native-screens clears the Toolbar's own
 * `contentInsetStartWithNavigation` when a left subview is present, so the gap
 * to the title has to come from here. iOS mounts the title in a separate centre
 * view and needs nothing.
 */
export const headerFill = ({
  leading = false,
  text = false,
} = {}): ViewStyle | null =>
  Platform.OS === "android" && !Platform.isTV
    ? {
        height: HEADER_FILL.height,
        // No slop beside a word, so a short one is as wide as the target.
        minWidth: text
          ? HEADER_TOUCH_TARGET
          : leading
            ? HEADER_FILL.leadingWidth
            : HEADER_FILL.width,
        paddingHorizontal: text ? HEADER_FILL.textInset : 0,
        marginRight: leading ? HEADER_FILL.titleGap : 0,
        borderRadius: HEADER_FILL.height / 2,
        backgroundColor: Colors.surfaceRaised,
        alignItems: "center",
        justifyContent: "center",
      }
    : null;

/**
 * How a header button is pressed on Android: where, and the ripple on its
 * fill. Undefined where the system draws the header's buttons.
 */
export const headerPress = ({
  leading = false,
  text = false,
} = {}): Pick<PressableProps, "hitSlop" | "android_ripple"> | undefined =>
  headerFill()
    ? {
        hitSlop: filledHitSlop(
          // A word's fill is at least as wide as the target by itself.
          text
            ? HEADER_TOUCH_TARGET
            : leading
              ? HEADER_FILL.leadingWidth
              : HEADER_FILL.width,
        ),
        // On the fill, which gives it its shape: in the foreground it would be square.
        android_ripple: {
          color: withAlpha(Colors.white, HEADER_RIPPLE_ALPHA),
        },
      }
    : undefined;

/**
 * Whether the header ends with two buttons at most: the page's first, and a
 * "..." with the rest of them in its menu. Material's rule, on Android only.
 */
export const headerKeepsTwo = (): boolean => headerFill() !== null;

/** The box of a glyph that opens a menu, as large as a `HeaderButton`'s. */
export const HeaderGlyph: React.FC<PropsWithChildren> = ({ children }) => (
  <View style={{ height: HEADER_ICON_SIZE, width: HEADER_ICON_SIZE }}>
    {children}
  </View>
);

export interface HeaderButtonProps extends Omit<PressableProps, "style"> {
  /**
   * `"left"` is round on Android, with the gap before the title. Defaults to
   * `"right"`. The same on iOS.
   */
  placement?: "left" | "right";
  /**
   * `"text"` restores the end inset for buttons that hold a label ("Save",
   * "Log out") rather than a glyph — text runs to the edge of its box, so with
   * zero inset the iOS 26 pill hugs the letters. Only a lone button needs it;
   * inside a `HeaderButtonGroup` the group's end padding already covers both
   * ends. Defaults to `"icon"`, which sits flush.
   */
  variant?: "icon" | "text";
  /**
   * Layout tweaks for buttons that hold more than one glyph. Do not add padding
   * or margins here — that is what knocks the button off the header grid.
   */
  style?: StyleProp<ViewStyle>;
}

export const HeaderButton: React.FC<PropsWithChildren<HeaderButtonProps>> = ({
  children,
  placement = "right",
  variant = "icon",
  style,
  ...props
}) => (
  <Pressable
    hitSlop={HEADER_HIT_SLOP}
    {...headerPress({
      leading: placement === "left",
      text: variant === "text",
    })}
    style={[
      {
        height: HEADER_ICON_SIZE,
        // Icons stay square; text buttons ("Save", "Log out") grow past it.
        minWidth: HEADER_ICON_SIZE,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: variant === "text" ? HEADER_INSET : 0,
      },
      headerFill({ leading: placement === "left", text: variant === "text" }),
      style,
    ]}
    {...props}
  >
    {children}
  </Pressable>
);

/**
 * Lays out header buttons in a row and owns all of their spacing: the gap
 * between them and the padding at each end of the iOS 26 pill. Buttons carry
 * none of it themselves, so a lone one — the `+` on watchlists, the library
 * filter — sits flush with no wrapper needed.
 *
 * The end padding drops away when only one child survives, since a pill drawn
 * around a single glyph has nothing to pad. That matters because most of these
 * groups are conditional (no sessions button for non-admins, no download row
 * for a Live TV programme), so "how many buttons" is a render-time answer.
 *
 * `Children.toArray` discards the `false` a short-circuited child renders, but
 * counts a fragment as one — so keep buttons as direct children rather than
 * grouping several inside a single fragment.
 */
export const HeaderButtonGroup: React.FC<PropsWithChildren<ViewProps>> = ({
  children,
  style,
  ...props
}) => {
  const isAlone = Children.toArray(children).length < 2;
  // Each fill has its own ends, the group adds none.
  const isFilled = headerFill() !== null;

  return (
    <View
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: isFilled ? HEADER_FILL.gap : HEADER_BUTTON_GAP,
          paddingHorizontal: isAlone || isFilled ? 0 : HEADER_INSET,
        },
        style,
      ]}
      {...props}
    >
      {children}
    </View>
  );
};
