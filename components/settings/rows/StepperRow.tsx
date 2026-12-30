import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { stepFrom } from "@/utils/settings/steps";
import { hintOf, type RowLook } from "./look";
import { RowFrame, RowText } from "./RowFrame";

const StepButton = ({
  testID,
  icon,
  disabled,
  atBound,
  onPress,
}: {
  readonly testID: string;
  readonly icon: "add" | "remove";
  readonly disabled: boolean;
  /** Greyed on its own: a closed row greys its whole control already. */
  readonly atBound: boolean;
  readonly onPress: () => void;
}) => (
  <Pressable
    testID={testID}
    onPress={onPress}
    disabled={disabled}
    hitSlop={8}
    style={[styles.button, atBound && styles.off]}
  >
    <Ionicons name={icon} size={18} color={Colors.foreground} />
  </Pressable>
);

/**
 * A number moved by its step between its bounds. A value an older build stored
 * outside them shows as it is, and the first step brings it back inside.
 * Screen readers adjust it with a swipe, as any adjustable control.
 */
export const StepperRow = ({
  look,
  value,
  valueLabel,
  min,
  max,
  step,
  onChange,
}: {
  readonly look: RowLook;
  readonly value: number | undefined;
  readonly valueLabel: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly onChange: (next: number) => void;
}) => {
  const current = value ?? min;
  const canLower = look.canOpen && current > min;
  const canRaise = look.canOpen && current < max;
  const move = (direction: 1 | -1) => {
    const next = stepFrom(
      { kind: "stepper", min, max, step },
      value,
      direction,
    );
    if (next !== null) onChange(next);
  };

  return (
    <RowFrame
      testID={look.rowTestID}
      title={look.title}
      description={look.description}
      notice={look.notice}
      dimmed={look.dimmed}
      accessible
      accessibilityRole='adjustable'
      accessibilityLabel={look.title}
      accessibilityValue={{ text: valueLabel }}
      accessibilityHint={hintOf(look)}
      accessibilityState={{ disabled: !look.canOpen }}
      accessibilityActions={
        look.canOpen ? [{ name: "increment" }, { name: "decrement" }] : []
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "increment" && canRaise) move(1);
        if (event.nativeEvent.actionName === "decrement" && canLower) move(-1);
      }}
      accessory={
        <View style={styles.stepper}>
          <StepButton
            testID={`${look.testID}-decrease`}
            icon='remove'
            disabled={!canLower}
            atBound={look.canOpen && !canLower}
            onPress={() => move(-1)}
          />
          <RowText style={styles.value}>{valueLabel}</RowText>
          <StepButton
            testID={`${look.testID}-increase`}
            icon='add'
            disabled={!canRaise}
            atBound={look.canOpen && !canRaise}
            onPress={() => move(1)}
          />
        </View>
      }
    />
  );
};

const styles = StyleSheet.create({
  stepper: { flexDirection: "row", alignItems: "center", gap: 10 },
  button: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: Colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  off: { opacity: 0.4 },
  value: { minWidth: 44, textAlign: "center" },
});
