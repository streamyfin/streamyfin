import {
  type OptionGroup,
  PlatformDropdown,
} from "@/components/PlatformDropdown";
import type { RowLook } from "./look";
import { type ResolvedOption, sameChoice, toggled } from "./options";
import { RowFrame } from "./RowFrame";
import { MenuTrigger } from "./SelectRow";

/** Several choices at once, each one on or off in the platform's menu. */
export const MultiSelectRow = ({
  look,
  options,
  value,
  valueLabel,
  onChange,
}: {
  readonly look: RowLook;
  readonly options: readonly ResolvedOption[];
  readonly value: readonly unknown[];
  readonly valueLabel: string;
  readonly onChange: (next: readonly unknown[]) => void;
}) => {
  const groups: OptionGroup[] = [
    {
      options: options.map((option) => ({
        type: "toggle" as const,
        label: option.label,
        value: value.some((chosen) => sameChoice(chosen, option.value)),
        onToggle: () => onChange(toggled(value, option.value)),
      })),
    },
  ];
  return (
    <RowFrame
      testID={look.rowTestID}
      title={look.title}
      description={look.description}
      notice={look.notice}
      dimmed={look.dimmed}
      accessory={
        <PlatformDropdown
          title={look.title}
          groups={groups}
          trigger={<MenuTrigger label={valueLabel} />}
          disabled={!look.canOpen}
          accessibilityRole='button'
          accessibilityLabel={look.title}
          accessibilityValue={valueLabel}
        />
      }
    />
  );
};
