import { Ionicons } from "@expo/vector-icons";
import { StyleSheet, View } from "react-native";
import {
  type OptionGroup,
  PlatformDropdown,
} from "@/components/PlatformDropdown";
import { Colors } from "@/constants/Colors";
import { type RowLook, VALUE_AND_CHEVRON } from "./look";
import { type ResolvedOption, sameChoice } from "./options";
import { RowFrame, RowText } from "./RowFrame";

/** The value and the chevron a menu opens from. */
export const MenuTrigger = ({ label }: { readonly label: string }) => (
  <View style={styles.trigger}>
    <RowText style={styles.value}>{label}</RowText>
    <Ionicons
      name='chevron-expand-sharp'
      size={18}
      color={Colors.foregroundDisabled}
    />
  </View>
);

/**
 * One choice among several, from the platform's menu. A locked menu does not
 * open; a menu left open when a lock lands writes nothing, the row's set reads
 * the lock at the write.
 */
export const SelectRow = ({
  look,
  options,
  closedChoices,
  value,
  valueLabel,
  onSelect,
}: {
  readonly look: RowLook;
  readonly options: readonly ResolvedOption[];
  /** The values among them that wait on another setting. */
  readonly closedChoices?: readonly unknown[];
  readonly value: unknown;
  readonly valueLabel: string;
  readonly onSelect: (value: unknown) => void;
}) => {
  const groups: OptionGroup[] = [
    {
      options: options.map((option) => ({
        type: "radio" as const,
        label: option.label,
        value: option.value,
        selected: sameChoice(option.value, value),
        disabled: closedChoices?.includes(option.value),
        onPress: () => onSelect(option.value),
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

const styles = StyleSheet.create({
  // No padding on the left: the row already spaces the control from its title,
  // and the value needs that width to stay on one line.
  trigger: {
    ...VALUE_AND_CHEVRON,
    justifyContent: "flex-end",
    minWidth: 44,
    paddingVertical: 6,
  },
  value: { color: Colors.foregroundMuted, flexShrink: 1, textAlign: "right" },
});
