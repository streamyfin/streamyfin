import { useEffect, useRef, useState } from "react";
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
  const [draft, setDraft] = useState(value ?? "");
  const editing = useRef(false);

  // A value set elsewhere (the plugin, a reset) shows unless the user is typing.
  useEffect(() => {
    if (!editing.current) setDraft(value ?? "");
  }, [value]);

  const commit = () => {
    editing.current = false;
    if (draft !== (value ?? "")) onChange(draft);
  };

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
          // A field the lock closed shows the value that holds, not a draft.
          value={look.canOpen ? draft : (value ?? "")}
          onChangeText={setDraft}
          onFocus={() => {
            editing.current = true;
          }}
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
