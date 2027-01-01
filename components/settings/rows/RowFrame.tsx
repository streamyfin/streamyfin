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
import { Colors } from "@/constants/Colors";
import {
  SETTINGS_LOCK_MAX_FONT_SCALE,
  SETTINGS_ROW_STACKS_FROM_FONT_SCALE,
} from "@/constants/Settings";

/**
 * Text that follows the system's text size. The app's shared Text turns font
 * scaling off; a settings row grows with the text instead.
 */
export const RowText = ({ style, ...props }: TextProps) => (
  <RNText style={[styles.foreground, style]} {...props} />
);

const TITLE_SIZE = 16;
/** A line of the system's fonts, for its size: about 1.2 on both platforms. */
const LINE_HEIGHT = 1.2;
const DOT_SIZE = 6;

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
        color={Colors.foregroundMuted}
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

/**
 * Given to a row whose setting the user changed: what the dot before its title
 * says to a screen reader. Null on the others.
 */
export const RowChangedContext = createContext<string | null>(null);

/**
 * The dot of a changed setting, in the margin before its title, so that no
 * text moves when it comes or goes.
 */
export const ChangedDot = ({
  label,
  fontSize,
  style,
}: {
  readonly label: string;
  /** Of the title it stands before: the dot stays on its first line. */
  readonly fontSize: number;
  readonly style?: ViewProps["style"];
}) => {
  const { fontScale } = useWindowDimensions();
  return (
    <View
      testID='setting-changed'
      accessible
      accessibilityLabel={label}
      style={[
        styles.dot,
        { top: (fontSize * fontScale * LINE_HEIGHT - DOT_SIZE) / 2 },
        style,
      ]}
    />
  );
};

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
  /** The accessory takes all the title leaves, and it shrinks, not the title. */
  readonly wideAccessory?: boolean;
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
  wideAccessory = false,
  onPress,
  pressTestID,
  disabled,
  titleStyle,
  leading,
  ...given
}: RowFrameProps) => {
  const { fontScale } = useWindowDimensions();
  const place = useContext(RowPlaceContext);
  const changed = useContext(RowChangedContext);
  const oneElement = onPress !== undefined || given.accessible === true;
  // One element hides its dot, and says it after its hint.
  const said =
    changed && oneElement
      ? {
          ...given,
          accessibilityHint: [given.accessibilityHint, changed]
            .filter(Boolean)
            .join(", "),
        }
      : given;
  const accessibility: typeof given =
    place && oneElement
      ? {
          ...said,
          accessibilityActions: [
            ...(given.accessibilityActions ?? []),
            { name: OPEN_PAGE_ACTION, label: place.openLabel },
          ],
          onAccessibilityAction: (event) =>
            event.nativeEvent.actionName === OPEN_PAGE_ACTION
              ? place.open()
              : given.onAccessibilityAction?.(event),
        }
      : said;
  const stacked =
    stackAccessory || fontScale >= SETTINGS_ROW_STACKS_FROM_FONT_SCALE;

  const words = (
    <>
      {changed ? (
        <ChangedDot
          label={changed}
          fontSize={TITLE_SIZE}
          style={styles.rowDot}
        />
      ) : null}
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
  const wide = wideAccessory && !stacked;
  const textStyle = [
    stacked && !leading ? styles.textStacked : styles.text,
    wide && styles.textKept,
  ];
  const text = place ? (
    <Pressable
      testID={`${testID}-open`}
      onPress={place.open}
      style={textStyle}
      accessible={!oneElement}
      accessibilityRole='link'
      // One element, which hides its texts: it says them all.
      accessibilityLabel={[
        title,
        description,
        place.name,
        notice?.text,
        changed,
      ]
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
            wide && styles.accessoryWide,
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
  foreground: { color: Colors.foreground },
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
  title: { fontSize: TITLE_SIZE },
  dot: {
    position: "absolute",
    width: DOT_SIZE,
    height: DOT_SIZE,
    borderRadius: DOT_SIZE / 2,
    backgroundColor: Colors.primary,
  },
  // In the row's own margin, of 16.
  rowDot: { left: -11 },
  description: { fontSize: 12, marginTop: 2, color: Colors.foregroundMuted },
  place: { fontSize: 12, marginTop: 2, color: Colors.foregroundMuted },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 3,
  },
  noticeText: { fontSize: 12, color: Colors.foregroundMuted, flexShrink: 1 },
  accessory: { flexShrink: 0, maxWidth: "60%", alignItems: "flex-end" },
  textKept: { flexShrink: 0 },
  accessoryWide: { flexShrink: 1, maxWidth: undefined },
  accessoryStacked: { alignSelf: "stretch", alignItems: "flex-start" },
  dimmed: { opacity: 0.5 },
  pressed: { backgroundColor: Colors.surfaceRaised },
});
