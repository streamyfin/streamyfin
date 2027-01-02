import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Keyboard,
  type KeyboardTypeOptions,
  Platform,
  StyleSheet,
  TextInput,
  type ViewInstance,
} from "react-native";
import type { RowLook } from "@/components/settings/rows/look";
import { useTextDraft } from "@/components/settings/rows/useTextDraft";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { pressAsOpener, pressedOpenerArm } from "@/utils/tvModalOpener";
import { settingRowProps, type TVRowPlacement } from "./settingRowProps";
import { TVRow, type TVRowInk } from "./TVRow";

/** The same for every secret: its length says something too. */
const MASK = "••••••••";

/** Mounted while typing, and no longer: at rest the row is one focus stop. */
const Field = ({
  testID,
  label,
  value,
  secret,
  placeholder,
  keyboardType,
  ink,
  onChange,
  onLeave,
  onDone,
}: {
  readonly testID: string;
  readonly label: string;
  readonly value: string | undefined;
  readonly secret: boolean;
  readonly placeholder?: string;
  readonly keyboardType?: KeyboardTypeOptions;
  readonly ink: TVRowInk;
  readonly onChange: (next: string) => void;
  /** Android TV: takes the focus from the field, which is about to go. */
  readonly onLeave: () => void;
  readonly onDone: () => void;
}) => {
  const { text, setDraft, commit } = useTextDraft({
    value,
    canOpen: true,
    onChange,
  });
  const finish = () => {
    commit();
    onDone();
  };
  // Back closes the keyboard of Android TV and leaves the field focused, with
  // no end of editing: the row would keep a field nothing types in.
  const latest = useRef({ finish, onLeave });
  useLayoutEffect(() => {
    latest.current = { finish, onLeave };
  });
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const hidden = Keyboard.addListener("keyboardDidHide", () => {
      latest.current.onLeave();
      latest.current.finish();
    });
    return () => hidden.remove();
  }, []);

  return (
    <TextInput
      testID={testID}
      autoFocus
      value={text}
      onChangeText={setDraft}
      onEndEditing={finish}
      {...(Platform.OS === "android" && {
        submitBehavior: "submit",
        onSubmitEditing: () => {
          onLeave();
          Keyboard.dismiss();
        },
      })}
      secureTextEntry={secret}
      placeholder={placeholder}
      keyboardType={keyboardType}
      placeholderTextColor={ink.color}
      autoCapitalize='none'
      autoCorrect={false}
      importantForAutofill='no'
      allowFontScaling={false}
      accessibilityLabel={label}
      style={[styles.field, ink]}
    />
  );
};

export interface TVTextRowProps extends TVRowPlacement {
  readonly look: RowLook;
  readonly value: string | undefined;
  /** What is wrong with the value, said on the row. */
  readonly problem?: string;
  readonly secret: boolean;
  readonly placeholder?: string;
  readonly keyboardType?: KeyboardTypeOptions;
  readonly onChange: (next: string) => void;
}

/**
 * A text typed with the system's keyboard, which a press opens. The row shows
 * what holds, masked when it is a secret.
 */
export const TVTextRow = ({
  look,
  value,
  problem,
  secret,
  placeholder,
  keyboardType,
  onChange,
  ...placement
}: TVTextRowProps) => {
  const { t } = useTranslation();
  const rowRef = useRef<ViewInstance>(null);
  const [typing, setTyping] = useState(false);
  // The text can open a question once typed: its page gives the focus back here.
  const armOpener = useRef<(() => void) | null>(null);
  // A lock landing while typing closes the field, and must not find it open
  // when it is lifted.
  if (typing && !look.canOpen) setTyping(false);

  // The field had the focus and is gone: the row takes it back.
  const wasTyping = useRef(false);
  useEffect(() => {
    if (wasTyping.current && !typing) requestTVFocus(rowRef.current);
    wasTyping.current = typing;
  }, [typing]);

  return (
    <TVRow
      {...settingRowProps(
        look,
        placement,
        t("home.settings.tv.hint_keyboard"),
        Platform.OS === "android"
          ? t("home.settings.tv.phone_keyboard_android")
          : t("home.settings.tv.phone_keyboard_apple"),
      )}
      problem={problem}
      focusRef={rowRef}
      active={typing}
      value={value ? (secret ? MASK : value) : t("common.none")}
      accessibilityRole='button'
      accessory={
        typing
          ? (ink) => (
              <Field
                testID={`${look.testID}-field`}
                label={look.title}
                value={value}
                secret={secret}
                placeholder={placeholder}
                keyboardType={keyboardType}
                ink={ink}
                onChange={(next) =>
                  pressAsOpener(armOpener.current, () => onChange(next))
                }
                // Android gives the focus of a field that lets go, or goes, to
                // the first row in sight: it lit up until this one had it back.
                onLeave={() => requestTVFocus(rowRef.current)}
                onDone={() => setTyping(false)}
              />
            )
          : undefined
      }
      onPress={() => {
        if (!look.canOpen) return;
        armOpener.current = pressedOpenerArm();
        setTyping(true);
      }}
    />
  );
};

const styles = StyleSheet.create({
  field: { flexGrow: 1, minWidth: "50%", textAlign: "right" },
});
