import { Ionicons } from "@expo/vector-icons";
import { createContext, type ReactNode, useContext } from "react";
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

/** Where a row drawn away from its page lives, a result of the search, and the way there. */
export interface RowPlace {
  readonly name: string;
  readonly openLabel: string;
  readonly open: () => void;
}

/**
 * Given to a row of the search: its title then opens its page, and the rest of
 * the row sets it, as on its page.
 */
export const RowPlaceContext = createContext<RowPlace | null>(null);

const OPEN_PAGE_ACTION = "open-page";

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
 * large. A row that acts as a whole is one element to screen readers, so among
 * the results of the search it offers its page as an action.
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
  ...given
}: RowFrameProps) => {
  const { fontScale } = useWindowDimensions();
  const place = useContext(RowPlaceContext);
  const oneElement = onPress !== undefined || given.accessible === true;
  const accessibility: typeof given =
    place && oneElement
      ? {
          ...given,
          accessibilityActions: [
            ...(given.accessibilityActions ?? []),
            { name: OPEN_PAGE_ACTION, label: place.openLabel },
          ],
          onAccessibilityAction: (event) =>
            event.nativeEvent.actionName === OPEN_PAGE_ACTION
              ? place.open()
              : given.onAccessibilityAction?.(event),
        }
      : given;
  const stacked =
    stackAccessory || fontScale >= SETTINGS_ROW_STACKS_FROM_FONT_SCALE;

  const words = (
    <>
      <RowText style={[styles.title, titleStyle, dimmed && styles.dimmed]}>
        {title}
      </RowText>
      {description ? (
        <RowText style={[styles.description, dimmed && styles.dimmed]}>
          {description}
        </RowText>
      ) : null}
      {place ? <RowText style={styles.place}>{place.name}</RowText> : null}
      {/* Full strength even on a greyed row: it says why. */}
      {notice ? <LockNotice {...notice} /> : null}
    </>
  );
  const textStyle = stacked && !leading ? styles.textStacked : styles.text;
  const text = place ? (
    <Pressable
      testID={`${testID}-open`}
      onPress={place.open}
      style={textStyle}
      accessible={!oneElement}
      accessibilityRole='link'
      // One element, which hides its texts: it says them all.
      accessibilityLabel={[title, description, place.name, notice?.text]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={place.openLabel}
    >
      {words}
    </Pressable>
  ) : (
    <View style={textStyle}>{words}</View>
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
  place: { fontSize: 12, marginTop: 2, color: "#C9A3FF" },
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
