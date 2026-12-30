import { type KeyboardTypeOptions, StyleSheet, TextInput } from "react-native";
import { Colors } from "@/constants/Colors";
import { hintOf, type RowLook } from "./look";
import { RowFrame } from "./RowFrame";
import { useTextDraft } from "./useTextDraft";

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
  const { text, setDraft, commit } = useTextDraft({
    value,
    canOpen: look.canOpen,
    onChange,
  });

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
          value={text}
          onChangeText={setDraft}
          onEndEditing={commit}
          editable={look.canOpen}
          secureTextEntry={secret}
          placeholder={placeholder}
          keyboardType={keyboardType}
          placeholderTextColor={Colors.foregroundDisabled}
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
    color: Colors.foreground,
    fontSize: 15,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: Colors.surfaceRaised,
  },
});
