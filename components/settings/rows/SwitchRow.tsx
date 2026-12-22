import { View } from "react-native";
import { SettingSwitch } from "@/components/common/SettingSwitch";
import { hintOf, type RowLook } from "./look";
import { RowFrame } from "./RowFrame";

/**
 * Keeps Android's keyboard focus out of a view's children, which pointerEvents
 * does not: the switch would be a second Tab stop, and it reads no focus prop
 * of its own. Despite its name it works on phones too; iOS ignores it. Spread,
 * as React Native's generated types leave it out.
 */
const NO_FOCUS_INSIDE = { tvFocusable: false };

/**
 * An on/off row. The row is the one press: the switch sits under a parent
 * that drops its touches, since a Switch ignores its own pointerEvents on
 * Android (.claude/learned-facts/switch-pointerevents-ignored.md). That parent
 * also keeps the keyboard off it.
 */
export const SwitchRow = ({
  look,
  value,
  onChange,
}: {
  readonly look: RowLook;
  readonly value: boolean;
  readonly onChange: (next: boolean) => void;
}) => (
  <RowFrame
    testID={look.rowTestID}
    pressTestID={look.testID}
    title={look.title}
    description={look.description}
    notice={look.notice}
    dimmed={look.dimmed}
    onPress={() => onChange(!value)}
    disabled={!look.canOpen}
    accessibilityRole='switch'
    accessibilityLabel={look.title}
    accessibilityHint={hintOf(look)}
    accessibilityState={{ checked: value, disabled: !look.canOpen }}
    accessory={
      <View
        pointerEvents='none'
        {...NO_FOCUS_INSIDE}
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
      >
        <SettingSwitch
          testID={`${look.testID}-switch`}
          value={value}
          disabled={!look.canOpen}
          onValueChange={onChange}
        />
      </View>
    }
  />
);
