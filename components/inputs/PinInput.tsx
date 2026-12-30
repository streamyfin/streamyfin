import { BottomSheetTextInput } from "@gorhom/bottom-sheet";
import React, { useCallback, useId, useImperativeHandle, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Platform,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  View,
  type ViewStyle,
} from "react-native";
import { Colors } from "@/constants/Colors";
import { NO_KEYBOARD_TOOLBAR } from "@/constants/Keyboard";

interface PinInputProps
  extends Omit<TextInputProps, "value" | "onChangeText" | "style"> {
  value: string;
  onChangeText: (text: string) => void;
  length?: number;
  autoFocus?: boolean;
  style?: StyleProp<ViewStyle>;
  /**
   * In a bottom sheet the field has to be the sheet's own input, or the sheet
   * does not move with the keyboard; anywhere else that input throws.
   */
  inBottomSheet?: boolean;
  /** Screen readers say how many digits are in, never which. */
  secret?: boolean;
}

export interface PinInputRef {
  focus: () => void;
}

const NO_AUTOFILL = {
  autoComplete: "off",
  importantForAutofill: "no",
  textContentType: "none",
} as const;

/**
 * Six cells over a hidden number field, for a PIN or a Quick Connect code.
 *
 * iOS shows no toolbar above its number pad, so the screen around it has to
 * offer a way out of the keyboard: a button kept above it, or a
 * DismissKeyboardArea.
 */
const PinInputComponent = React.forwardRef<PinInputRef, PinInputProps>(
  (props, ref) => {
    const {
      value,
      onChangeText,
      length = 6,
      style,
      autoFocus,
      inBottomSheet = true,
      secret = false,
      ...rest
    } = props;
    const { t } = useTranslation();
    const Input = inBottomSheet ? BottomSheetTextInput : TextInput;

    const inputRef = useRef<any>(null);
    const activeIndex = value.length;
    // A new id on each mount. Fabric reuses a text input's native view and
    // diffs the new props against the ones that view had: its reuse clears
    // the id, so the same id again would never be set back.
    const instanceId = useId();
    const toolbarId = `${NO_KEYBOARD_TOOLBAR}-${instanceId}`;

    // iOS empties a password field on the first key after it gets the focus
    // back, and reports that before the key itself. The digits already in are
    // kept, and the key acts on them.
    const isEmptiedByNextKey = useRef(false);
    const emptied = useRef<string | null>(null);
    const handleFocus: TextInputProps["onFocus"] = (event) => {
      isEmptiedByNextKey.current =
        Platform.OS === "ios" && secret && value.length > 0;
      rest.onFocus?.(event);
    };
    const handleChangeText = (text: string) => {
      const wasEmptied = isEmptiedByNextKey.current && text === "";
      isEmptiedByNextKey.current = false;
      const kept = emptied.current;
      emptied.current = wasEmptied ? value : null;
      if (wasEmptied) {
        // All there is when that key was backspace.
        onChangeText(value.slice(0, -1));
      } else if (kept !== null && kept === value) {
        // A digit follows before the field is drawn again.
        onChangeText((kept + text).slice(0, length));
      } else {
        onChangeText(text);
      }
    };

    const handlePress = useCallback(() => {
      inputRef.current?.focus();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => inputRef.current?.focus(),
      }),
      [],
    );

    return (
      <View style={[styles.container, style]}>
        <Input
          ref={inputRef}
          value={value}
          onChangeText={handleChangeText}
          keyboardType='number-pad'
          // react-native-tvos adds a toolbar with a "Default" button above
          // every iOS number pad, which upstream React Native and native apps
          // do not have. The sheets around this input keep their buttons above
          // the keyboard, and a tap beside the field closes it.
          inputAccessoryViewID={toolbarId}
          maxLength={length}
          secureTextEntry={secret}
          // The PIN is the app's own. A password manager would offer the
          // Jellyfin password in it, or to save the PIN as one.
          {...(secret && NO_AUTOFILL)}
          style={styles.hiddenInput}
          autoFocus={autoFocus}
          {...rest}
          onFocus={handleFocus}
        />
        {/* A press of its own, so a tap that opens the keyboard does not
            also reach an area that closes it. */}
        <Pressable
          // As one element the label stands in for the digits in the cells.
          accessible={secret}
          accessibilityRole={secret ? "button" : undefined}
          accessibilityLabel={
            secret
              ? t("pin.digits_entered", { count: value.length, total: length })
              : undefined
          }
          style={styles.cells}
          onPress={handlePress}
        >
          {Array(length)
            .fill(0)
            .map((_, i) => (
              <View
                key={i}
                style={[
                  styles.cell,
                  i === activeIndex && styles.activeCell,
                  i === activeIndex - 1 && styles.filledCell,
                ]}
              >
                <Text style={styles.digit}>{value[i]}</Text>
                {i === activeIndex && <View style={styles.cursor} />}
              </View>
            ))}
        </Pressable>
      </View>
    );
  },
);

PinInputComponent.displayName = "PinInput";

export const PinInput = PinInputComponent;

const styles = StyleSheet.create({
  container: {
    width: "100%",
  },
  hiddenInput: {
    position: "absolute",
    width: 1,
    height: 1,
    opacity: 0,
  },
  cells: {
    flexDirection: "row",
    justifyContent: "space-between",
    width: "100%",
  },
  cell: {
    width: 40,
    height: 48,
    borderWidth: 1,
    borderColor: Colors.outline,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.surfaceRaised,
  },
  activeCell: {
    borderColor: Colors.primary,
  },
  filledCell: {
    borderColor: Colors.white20,
  },
  digit: {
    fontSize: 24,
    color: Colors.foreground,
    fontWeight: "500",
  },
  cursor: {
    position: "absolute",
    width: 2,
    height: 24,
    backgroundColor: Colors.primary,
  },
});
