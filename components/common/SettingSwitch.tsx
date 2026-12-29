import type React from "react";
import { Platform, Switch, type SwitchProps, View } from "react-native";
import { SwitchColors } from "@/constants/Colors";

/**
 * Settings toggle. Android's native Switch lays out ~40px tall / ~56px wide and
 * inflates list rows (iOS renders it ~31px). A plain `transform: scale` is
 * visual-only and does NOT shrink the layout box, so we pin the Switch inside a
 * FIXED-SIZE box (overflow hidden) and center it:
 *  - the fixed height caps the row height (compact, uniform rows),
 *  - the fixed width + centering keep the switch in the exact same spot in the
 *    on/off states (a non-fixed wrapper let its width fluctuate between states,
 *    which shifted the switch sideways on toggle).
 * iOS renders the switch untouched.
 *
 * Tunables: BOX_H drives the row height; SCALE shrinks the visual to fit the
 * box; keep BOX_W >= scaled visual width to avoid clipping the switch sideways.
 */
const BOX_W = 40;
const BOX_H = 30;
const SCALE = 0.9;

// The app's colours, not the system accent (#1017). A caller's own win.
const TRACK = { false: SwitchColors.trackOff, true: SwitchColors.trackOn };

export const SettingSwitch: React.FC<SwitchProps> = (props) => {
  const colours: SwitchProps = {
    trackColor: TRACK,
    thumbColor: SwitchColors.thumb,
    ios_backgroundColor: SwitchColors.trackOff,
    ...props,
  };
  if (Platform.OS !== "android") return <Switch {...colours} />;
  return (
    <View
      style={{
        width: BOX_W,
        height: BOX_H,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
    >
      <Switch
        {...colours}
        style={[props.style, { transform: [{ scale: SCALE }] }]}
      />
    </View>
  );
};

/**
 * Keeps Android's keyboard focus out of a view's children, which pointerEvents
 * does not: the switch would be a second Tab stop, and it reads no focus prop
 * of its own. Despite its name it works on phones too; iOS ignores it. Spread,
 * as React Native's generated types leave it out.
 */
const NO_FOCUS_INSIDE = { tvFocusable: false };

/**
 * The switch of a row that is itself the one press, and the one thing screen
 * readers find. The parent drops the touches, since a Switch ignores its own
 * pointerEvents on Android (.claude/learned-facts/switch-pointerevents-ignored.md),
 * and also keeps the keyboard off it.
 */
export const InertSwitch: React.FC<SwitchProps> = (props) => (
  <View
    pointerEvents='none'
    {...NO_FOCUS_INSIDE}
    accessibilityElementsHidden
    importantForAccessibility='no-hide-descendants'
  >
    <SettingSwitch {...props} />
  </View>
);
