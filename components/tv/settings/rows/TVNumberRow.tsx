import { Ionicons } from "@expo/vector-icons";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Text } from "@/components/common/Text";
import type { RowLook } from "@/components/settings/rows/look";
import { useTVStepKeys } from "@/components/tv/hooks/useTVStepKeys";
import { type StepperControl, stepFrom } from "@/utils/settings/steps";
import { settingRowProps, type TVRowPlacement } from "./settingRowProps";
import { TVRow } from "./TVRow";

/**
 * A number, changed in place: left and right move it by its step while it has
 * the focus, a press opens the list of its values. One focus stop, so moving
 * down the page goes through it like any row.
 */
export const TVNumberRow = ({
  look,
  control,
  value,
  valueLabel,
  onChange,
  onOpen,
  ...placement
}: TVRowPlacement & {
  readonly look: RowLook;
  readonly control: StepperControl;
  readonly value: number | undefined;
  readonly valueLabel: string;
  readonly onChange: (next: number) => void;
  /** Opens the list. */
  readonly onOpen: () => void;
}) => {
  const { t } = useTranslation();
  const [focused, setFocused] = useState(false);
  // Two presses can come before a render: the second starts from the first.
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  });
  const move = (direction: 1 | -1) => {
    const next = look.canOpen
      ? stepFrom(control, latest.current, direction)
      : null;
    if (next === null) return;
    latest.current = next;
    onChange(next);
  };
  useTVStepKeys(focused, move);

  const canMove = (direction: 1 | -1) =>
    stepFrom(control, value, direction) !== null;
  return (
    <TVRow
      {...settingRowProps(look, placement, t("home.settings.tv.hint_number"))}
      value={valueLabel}
      accessibilityRole='adjustable'
      accessibilityActions={
        look.canOpen ? [{ name: "increment" }, { name: "decrement" }] : []
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "increment") move(1);
        if (event.nativeEvent.actionName === "decrement") move(-1);
      }}
      accessory={(ink) => {
        const arrow = (
          name: "chevron-back" | "chevron-forward",
          on: boolean,
        ) =>
          // Kept in place unseen, so that the value does not move with the focus.
          look.canOpen ? (
            <View style={{ opacity: focused ? (on ? 1 : 0.3) : 0 }}>
              <Ionicons name={name} size={ink.fontSize} color={ink.color} />
            </View>
          ) : null;
        return (
          <>
            {arrow("chevron-back", canMove(-1))}
            <Text style={ink}>{valueLabel}</Text>
            {arrow("chevron-forward", canMove(1))}
          </>
        );
      }}
      onPress={() => {
        if (look.canOpen) onOpen();
      }}
      onFocusChange={setFocused}
    />
  );
};
