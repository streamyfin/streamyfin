import { Ionicons } from "@expo/vector-icons";
import { type ReactNode, useState } from "react";
import {
  type AccessibilityProps,
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type ViewProps,
} from "react-native";
import { Text } from "@/components/common/Text";
import type { RowNotice } from "@/components/settings/rows/RowFrame";
import { useTVFocusAnimation } from "@/components/tv/hooks/useTVFocusAnimation";
import { TV_SETTINGS_FOCUS_SCALE } from "@/constants/Settings";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useTVModalFocusRestore } from "@/hooks/useTVModalFocusRestore";
import { scaleSize } from "@/utils/scaleSize";
import { useTVPanel } from "../TVSettingsPanel";

/** What a row's right side is drawn with: dark on the white of the focus. */
export interface TVRowInk {
  readonly color: string;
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
  readonly description?: string;
  readonly notice?: RowNotice;
  readonly about?: string;
  readonly hint?: string;
  /** Greyed out, and still reachable: the panel says why (#1885). */
  readonly dimmed?: boolean;
  /** Its value in words, on the right. */
  readonly value?: string;
  /** Around the value, or in its place. */
  readonly accessory?: (ink: TVRowInk) => ReactNode;
  /** Takes the focus as its page opens; one row of a page. */
  readonly preferred?: boolean;
  /** Drawn as under the focus while its keyboard has it. */
  readonly active?: boolean;
  /**
   * Given `armFocusRestore`, for a press that opens a page: closing that page
   * brings the focus back here.
   */
  readonly onPress: (armFocusRestore: () => void) => void;
  readonly onFocusChange?: (focused: boolean) => void;
  readonly focusRef?: Parameters<typeof useTVModalFocusRestore>[0];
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
  description,
  notice,
  about,
  hint,
  dimmed = false,
  value,
  accessory,
  preferred = false,
  active = false,
  onPress,
  onFocusChange,
  focusRef,
  accessibilityState,
  ...accessibility
}: TVRowProps) => {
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
  const restore = useTVModalFocusRestore(focusRef, preferred && !landed);
  useTVPanel(focused, { title, description, notice, about, hint });

  const lit = focused || active;
  const ink: TVRowInk = {
    color: lit ? "#3B3B44" : "#A9A9B6",
    fontSize: typography.callout,
  };
  return (
    <View testID={rowTestID}>
      <Pressable
        testID={testID}
        ref={restore.openerRef}
        hasTVPreferredFocus={restore.hasTVPreferredFocus}
        onPress={() => onPress(restore.armFocusRestore)}
        onFocus={handleFocus}
        onBlur={handleBlur}
        accessibilityLabel={title}
        accessibilityValue={{ text: value ?? "" }}
        accessibilityHint={notice?.text ?? description}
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
              paddingHorizontal: scaleSize(24),
              gap: scaleSize(24),
              backgroundColor: lit
                ? dimmed
                  ? "rgba(255, 255, 255, 0.55)"
                  : "#FFFFFF"
                : "rgba(255, 255, 255, 0.06)",
              opacity: dimmed && !lit ? 0.45 : 1,
            },
          ]}
        >
          <Text
            style={[
              styles.title,
              {
                fontSize: typography.callout,
                color: lit ? "#0B0B0D" : "#FFFFFF",
              },
            ]}
          >
            {title}
          </Text>
          <View style={[styles.value, { gap: scaleSize(10) }]}>
            {accessory?.(ink) ??
              (value === undefined ? null : (
                <Text style={[styles.valueText, ink]}>{value}</Text>
              ))}
            {notice?.locked ? (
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
  title: { flexShrink: 1, fontWeight: "600" },
  value: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    maxWidth: "60%",
  },
  valueText: { flexShrink: 1, textAlign: "right" },
});
