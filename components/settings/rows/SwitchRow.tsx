import { InertSwitch } from "@/components/common/SettingSwitch";
import { hintOf, type RowLook } from "./look";
import { RowFrame } from "./RowFrame";

/** An on/off row. The row is the one press. */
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
      <InertSwitch
        testID={`${look.testID}-switch`}
        value={value}
        disabled={!look.canOpen}
        onValueChange={onChange}
      />
    }
  />
);
