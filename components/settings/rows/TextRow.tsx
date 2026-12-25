import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type KeyboardTypeOptions, StyleSheet, TextInput } from "react-native";
import { hintOf, type RowLook } from "./look";
import { RowFrame } from "./RowFrame";

/**
 * A text the user types, written when the field is left. A secret is masked
 * and never handed to screen readers or the row's other texts. A locked field
 * opens no keyboard.
 */
export interface TextRowProps {
  readonly look: RowLook;
  readonly value: string | undefined;
  readonly secret: boolean;
  readonly placeholder?: string;
  readonly keyboardType?: KeyboardTypeOptions;
  readonly onChange: (next: string) => void;
}

export const TextRow = ({
  look,
  value,
  secret,
  placeholder,
  keyboardType,
  onChange,
}: TextRowProps) => {
  // Null until the user types: the field shows the value that holds, and
  // leaving it writes nothing.
  const [draft, setDraft] = useState<string | null>(null);
  // A lock landing while typing drops the draft: it must not come back with
  // the lock lifted.
  if (draft !== null && !look.canOpen) setDraft(null);

  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== (value ?? "")) onChange(draft);
  };
  // Taken off the screen while typed in, it gets no end of editing: the cross
  // of the settings' search clears its results without leaving the field.
  const latestCommit = useRef(commit);
  useLayoutEffect(() => {
    latestCommit.current = commit;
  });
  useEffect(() => () => latestCommit.current(), []);

  return (
    <RowFrame
      testID={look.rowTestID}
      title={look.title}
      description={look.description}
      notice={look.notice}
      dimmed={look.dimmed}
      stackAccessory
      accessory={
        <TextInput
          testID={look.testID}
          value={draft ?? value ?? ""}
          onChangeText={setDraft}
          onEndEditing={commit}
          editable={look.canOpen}
          secureTextEntry={secret}
          placeholder={placeholder}
          keyboardType={keyboardType}
          placeholderTextColor='#5A5960'
          autoCapitalize='none'
          autoCorrect={false}
          importantForAutofill='no'
          accessibilityLabel={look.title}
          accessibilityHint={hintOf(look)}
          accessibilityState={{ disabled: !look.canOpen }}
          style={styles.input}
        />
      }
    />
  );
};

const styles = StyleSheet.create({
  input: {
    alignSelf: "stretch",
    color: "white",
    fontSize: 15,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: "#262626",
  },
});
