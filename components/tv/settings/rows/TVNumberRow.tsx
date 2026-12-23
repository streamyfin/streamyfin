import { Ionicons } from "@expo/vector-icons";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Text } from "@/components/common/Text";
import type { RowLook } from "@/components/settings/rows/look";
import { useTVStepKeys } from "@/components/tv/hooks/useTVStepKeys";
import { type StepperControl, stepFrom } from "@/utils/settings/steps";
import { TVRow, type TVRowProps } from "./TVRow";

/** What every row of a setting takes from its page. */
export type TVRowPlacement = Pick<TVRowProps, "about" | "preferred">;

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
  /** Opens the list, given what brings the focus back from it. */
  readonly onOpen: (armFocusRestore: () => void) => void;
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
      {...placement}
      rowTestID={look.rowTestID}
      testID={look.testID}
      title={look.title}
      description={look.description}
      notice={look.notice}
      hint={look.canOpen ? t("home.settings.tv.hint_number") : undefined}
      dimmed={look.dimmed}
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
      onPress={(armFocusRestore) => {
        if (look.canOpen) onOpen(armFocusRestore);
      }}
      onFocusChange={setFocused}
    />
  );
};
