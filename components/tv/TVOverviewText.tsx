import { BlurView } from "expo-blur";
import { useFocusEffect, useIsFocused } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewInstance,
  type ViewProps,
} from "react-native";
import { Text } from "@/components/common/Text";
import { TV_DETAIL_OVERVIEW_MAX_WIDTH_RATIO } from "@/constants/TVDetailLayout";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";
import { store } from "@/utils/store";

const OVERVIEW_PREVIEW_LINES = 4;

export function TVOverviewText({
  text,
  style,
  ...props
}: ViewProps & { text: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const isScreenFocused = useIsFocused();
  const typography = useScaledTVTypography();
  const { width: windowWidth } = useWindowDimensions();
  const [truncated, setTruncated] = useState(false);
  const openerRef = useRef<ViewInstance>(null);
  const restoreFocus = useRef(false);

  useFocusEffect(
    useCallback(() => {
      if (!restoreFocus.current) return;
      restoreFocus.current = false;
      const frame = requestAnimationFrame(() =>
        requestTVFocus(openerRef.current),
      );
      return () => cancelAnimationFrame(frame);
    }, []),
  );

  const open = () => {
    if (store.get(tvOverviewModalAtom)) return;
    store.set(tvOverviewModalAtom, text);
    restoreFocus.current = true;
    router.push("/(auth)/tv-overview-modal");
  };

  const textStyle = {
    color: "#E5E7EB",
    fontSize: typography.body,
    lineHeight: Math.max(typography.body, scaleSize(32)),
  };

  return (
    <View
      {...props}
      style={[
        { maxWidth: windowWidth * TV_DETAIL_OVERVIEW_MAX_WIDTH_RATIO },
        style,
      ]}
    >
      <BlurView
        intensity={10}
        tint='light'
        style={{ borderRadius: scaleSize(8), overflow: "hidden" }}
      >
        <Pressable
          ref={openerRef}
          accessibilityRole={truncated ? "button" : undefined}
          disabled={truncated && !isScreenFocused}
          focusable={truncated && isScreenFocused}
          onPress={truncated ? open : undefined}
          style={({ focused }) => ({
            padding: scaleSize(16),
            backgroundColor: "rgba(0,0,0,0.3)",
            borderRadius: scaleSize(8),
            borderWidth: scaleSize(2),
            borderColor: focused ? "#fff" : "transparent",
          })}
        >
          <View>
            <Text style={textStyle} numberOfLines={OVERVIEW_PREVIEW_LINES}>
              {text}
            </Text>
            {/* Measure the uncapped text at the preview's width on both platforms. */}
            <View
              accessibilityElementsHidden
              importantForAccessibility='no-hide-descendants'
              pointerEvents='none'
              style={styles.measurement}
            >
              <Text
                style={textStyle}
                onTextLayout={({ nativeEvent }) =>
                  setTruncated(
                    nativeEvent.lines.length > OVERVIEW_PREVIEW_LINES,
                  )
                }
              >
                {text}
              </Text>
            </View>
          </View>
          {truncated && (
            <Text
              style={{ fontSize: typography.callout, marginTop: scaleSize(4) }}
            >
              {t("item_card.show_more")}
            </Text>
          )}
        </Pressable>
      </BlurView>
    </View>
  );
}

const styles = StyleSheet.create({
  measurement: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    opacity: 0,
  },
});
