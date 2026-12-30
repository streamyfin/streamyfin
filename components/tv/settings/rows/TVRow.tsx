import { Ionicons } from "@expo/vector-icons";
import { createContext, type ReactNode, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type AccessibilityProps,
  Animated,
  type OpaqueColorValue,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type ViewProps,
} from "react-native";
import { Text } from "@/components/common/Text";
import { useTVFocusAnimation } from "@/components/tv/hooks/useTVFocusAnimation";
import { Colors } from "@/constants/Colors";
import { TV_SETTINGS_FOCUS_SCALE } from "@/constants/Settings";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useTVModalOpener } from "@/hooks/useTVModalOpener";
import { scaleSize } from "@/utils/scaleSize";
import { type TVPanelContent, useTVPanel } from "../TVSettingsPanel";

const DOT_SIZE = 10;

/** Given to a row drawn away from its page, a result of the search: where it lives. */
export const TVRowPlaceContext = createContext<string | null>(null);

/** What a row's right side is drawn with: dark on the white of the focus. */
export interface TVRowInk {
  readonly color: string | OpaqueColorValue;
  readonly fontSize: number;
}

export interface TVRowProps
  extends Pick<
      AccessibilityProps,
      "accessibilityRole" | "accessibilityState" | "accessibilityActions"
    >,
    Pick<ViewProps, "onAccessibilityAction"> {
  /** On the row's outer view. */
  readonly rowTestID?: string;
  /** On what takes the focus. */
  readonly testID: string;
  readonly title: string;
  /** How many lines its title takes at most; all of them without it. */
  readonly titleLines?: number;
  /** What is wrong with its value, under the title. */
  readonly problem?: string;
  /** What the left of the screen says while it has the focus. */
  readonly panel: TVPanelContent;
  readonly accessibilityHint?: string;
  /** Set by an administrator: a lock after the value. */
  readonly locked?: boolean;
  /** Greyed out, and still reachable: the panel says why (#1885). */
  readonly dimmed?: boolean;
  /** Set by the user: a dot before its title. */
  readonly changed?: boolean;
  /** Its value in words, on the right. */
  readonly value?: string;
  /** Around the value, or in its place. */
  readonly accessory?: (ink: TVRowInk) => ReactNode;
  /** Takes the focus as its page opens; one row of a page. */
  readonly preferred?: boolean;
  /** Drawn as under the focus while its keyboard has it. */
  readonly active?: boolean;
  /**
   * A press that opens a page calls `armPressedOpener` right before the push:
   * closing that page brings the focus back here.
   */
  readonly onPress: () => void;
  readonly onFocusChange?: (focused: boolean) => void;
  readonly focusRef?: Parameters<typeof useTVModalOpener>[0]["ref"];
}

/**
 * One row of a TV settings page: white under the focus, its value in words on
 * the right, a lock after it when an administrator set it. It is always
 * reachable. `disabled` would take it out of the remote's way, and the reason
 * it cannot change with it.
 */
export const TVRow = ({
  rowTestID,
  testID,
  title,
  titleLines,
  problem,
  panel,
  locked = false,
  dimmed = false,
  changed = false,
  value,
  accessory,
  preferred = false,
  active = false,
  onPress,
  onFocusChange,
  focusRef,
  accessibilityState,
  accessibilityHint,
  ...accessibility
}: TVRowProps) => {
  const { t } = useTranslation();
  const place = useContext(TVRowPlaceContext);
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({
      scaleAmount: TV_SETTINGS_FOCUS_SCALE,
      onFocus: () => {
        setLanded(true);
        onFocusChange?.(true);
      },
      onBlur: () => onFocusChange?.(false),
    });
  // Asked for once: a view that keeps the preferred focus can take it back at
  // a later layout (.claude/learned-facts/tv-preferred-focus-grabs-on-mount.md).
  const [landed, setLanded] = useState(false);
  const opener = useTVModalOpener({
    onPress,
    ref: focusRef,
    hasTVPreferredFocus: preferred && !landed,
  });
  useTVPanel(focused, panel);

  const lit = focused || active;
  const paddingHorizontal = scaleSize(24);
  const dotSize = scaleSize(DOT_SIZE);
  const ink: TVRowInk = {
    color: lit ? Colors.black80 : Colors.foregroundMuted,
    fontSize: typography.callout,
  };
  return (
    <View testID={rowTestID}>
      <Pressable
        testID={testID}
        ref={opener.ref}
        hasTVPreferredFocus={opener.hasTVPreferredFocus}
        onPress={opener.onPress}
        onFocus={handleFocus}
        onBlur={handleBlur}
        // What is wrong with it too: hints can be turned off.
        accessibilityLabel={[title, place, problem].filter(Boolean).join(", ")}
        // One element, which hides its dot.
        accessibilityHint={
          [accessibilityHint, changed && t("home.settings.reset.changed")]
            .filter(Boolean)
            .join(", ") || undefined
        }
        accessibilityValue={value === undefined ? undefined : { text: value }}
        // Android takes a view said disabled out of the focus order
        // (.claude/learned-facts/accessibility-state-disabled-disables-the-view-on-android.md).
        accessibilityState={
          Platform.OS === "ios"
            ? { ...accessibilityState, disabled: dimmed }
            : accessibilityState
        }
        {...accessibility}
      >
        <Animated.View
          style={[
            animatedStyle,
            styles.row,
            {
              borderRadius: scaleSize(12),
              paddingVertical: scaleSize(16),
              paddingHorizontal,
              gap: scaleSize(24),
              backgroundColor: lit
                ? dimmed
                  ? Colors.white50
                  : Colors.white
                : Colors.white05,
              opacity: dimmed && !lit ? 0.45 : 1,
            },
          ]}
        >
          {changed ? (
            <View
              testID='setting-changed'
              style={[
                styles.dot,
                {
                  left: (paddingHorizontal - dotSize) / 2,
                  width: dotSize,
                  height: dotSize,
                  borderRadius: dotSize / 2,
                  backgroundColor: lit ? Colors.black : Colors.white,
                },
              ]}
            />
          ) : null}
          <View style={styles.texts}>
            <Text
              numberOfLines={titleLines}
              style={[
                styles.title,
                {
                  fontSize: typography.callout,
                  color: lit ? Colors.black : Colors.foreground,
                },
              ]}
            >
              {title}
            </Text>
            {place ? <Text style={ink}>{place}</Text> : null}
            {problem ? (
              <Text
                style={{
                  fontSize: ink.fontSize,
                  color: lit ? Colors.dangerDark : Colors.dangerLight,
                }}
              >
                {problem}
              </Text>
            ) : null}
          </View>
          <View
            style={[
              styles.value,
              active && styles.grown,
              { gap: scaleSize(10) },
            ]}
          >
            {accessory?.(ink) ??
              (value === undefined ? null : (
                <Text style={[styles.valueText, ink]}>{value}</Text>
              ))}
            {locked ? (
              <Ionicons
                name='lock-closed'
                size={typography.callout}
                color={ink.color}
              />
            ) : null}
          </View>
        </Animated.View>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  texts: { flexShrink: 1 },
  title: { fontWeight: "600" },
  // In the row's own margin, so that no text moves; without a top, the row
  // centers it.
  dot: { position: "absolute" },
  // The title gives way first: a short value would otherwise break inside a word.
  value: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    maxWidth: "60%",
  },
  grown: { flexGrow: 1 },
  valueText: { flexShrink: 1, textAlign: "right" },
});
