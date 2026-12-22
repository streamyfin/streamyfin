import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import {
  type AccessibilityProps,
  Pressable,
  Text as RNText,
  type StyleProp,
  StyleSheet,
  type TextProps,
  type TextStyle,
  useWindowDimensions,
  View,
  type ViewProps,
} from "react-native";
import {
  SETTINGS_LOCK_MAX_FONT_SCALE,
  SETTINGS_ROW_STACKS_FROM_FONT_SCALE,
} from "@/constants/Settings";

/**
 * Text that follows the system's text size. The app's shared Text turns font
 * scaling off; a settings row grows with the text instead.
 */
export const RowText = ({ style, ...props }: TextProps) => (
  <RNText style={[styles.white, style]} {...props} />
);

const LOCK_GREY = "#8D8D9B";

/**
 * Why a row cannot be changed: the admin's mention with a lock, or the
 * setting it waits on. Grey, never red: nothing is wrong (maquette D1 A).
 */
export const LockNotice = ({
  text,
  locked,
}: {
  readonly text: string;
  readonly locked: boolean;
}) => (
  <View style={styles.notice}>
    {locked ? (
      // An icon keeps its size at any system text size unless told to follow it.
      <Ionicons
        name='lock-closed'
        size={12}
        color={LOCK_GREY}
        allowFontScaling
        maxFontSizeMultiplier={SETTINGS_LOCK_MAX_FONT_SCALE}
      />
    ) : null}
    <RowText style={styles.noticeText}>{text}</RowText>
  </View>
);

export interface RowNotice {
  readonly text: string;
  readonly locked: boolean;
}

interface RowFrameProps
  extends AccessibilityProps,
    Pick<ViewProps, "onAccessibilityAction"> {
  /** On the row's outer view: `setting-row-<key>`. */
  readonly testID: string;
  readonly title: string;
  readonly description?: string;
  readonly notice?: RowNotice;
  /** Greyed out: locked, or waiting on another setting. */
  readonly dimmed: boolean;
  readonly accessory?: ReactNode;
  /** Puts the accessory under the title at any text size: a text field. */
  readonly stackAccessory?: boolean;
  /** The whole row acts: its press, and its test id. */
  readonly onPress?: () => void;
  readonly pressTestID?: string;
  readonly disabled?: boolean;
  /** An action's colour. */
  readonly titleStyle?: StyleProp<TextStyle>;
  /** Drawn before the title, an icon of the settings home. */
  readonly leading?: ReactNode;
}

/**
 * One row of a settings group: the title, its description and notice on the
 * left, the control on the right, or under the title once the system text is
 * large. A row that acts as a whole is one element to screen readers.
 */
export const RowFrame = ({
  testID,
  title,
  description,
  notice,
  dimmed,
  accessory,
  stackAccessory = false,
  onPress,
  pressTestID,
  disabled,
  titleStyle,
  leading,
  ...accessibility
}: RowFrameProps) => {
  const { fontScale } = useWindowDimensions();
  const stacked =
    stackAccessory || fontScale >= SETTINGS_ROW_STACKS_FROM_FONT_SCALE;

  const text = (
    <View style={stacked && !leading ? styles.textStacked : styles.text}>
      <RowText style={[styles.title, titleStyle, dimmed && styles.dimmed]}>
        {title}
      </RowText>
      {description ? (
        <RowText style={[styles.description, dimmed && styles.dimmed]}>
          {description}
        </RowText>
      ) : null}
      {/* Full strength even on a greyed row: it says why. */}
      {notice ? <LockNotice {...notice} /> : null}
    </View>
  );
  const body = (
    <View style={[styles.row, stacked && styles.stacked]}>
      {leading ? (
        <View style={styles.leadingRow}>
          {leading}
          {text}
        </View>
      ) : (
        text
      )}
      {accessory ? (
        <View
          style={[
            stacked ? styles.accessoryStacked : styles.accessory,
            dimmed && styles.dimmed,
          ]}
        >
          {accessory}
        </View>
      ) : null}
    </View>
  );

  if (!onPress) {
    return (
      <View testID={testID} {...accessibility}>
        {body}
      </View>
    );
  }
  return (
    <View testID={testID}>
      <Pressable
        testID={pressTestID}
        onPress={onPress}
        disabled={disabled}
        style={({ pressed }) => pressed && !disabled && styles.pressed}
        {...accessibility}
      >
        {body}
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  white: { color: "white" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 12,
  },
  stacked: { flexDirection: "column", alignItems: "stretch", gap: 8 },
  text: { flexShrink: 1, flexGrow: 1 },
  textStacked: { alignSelf: "stretch" },
  leadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flexShrink: 1,
    flexGrow: 1,
  },
  title: { fontSize: 16 },
  description: { fontSize: 12, marginTop: 2, color: "#9899A1" },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 3,
  },
  noticeText: { fontSize: 12, color: LOCK_GREY, flexShrink: 1 },
  accessory: { flexShrink: 0, maxWidth: "60%", alignItems: "flex-end" },
  accessoryStacked: { alignSelf: "stretch", alignItems: "flex-start" },
  dimmed: { opacity: 0.5 },
  pressed: { backgroundColor: "#262626" },
});
