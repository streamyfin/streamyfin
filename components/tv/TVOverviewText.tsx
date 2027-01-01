import { BlurView } from "expo-blur";
import { useNavigation } from "expo-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewProps,
} from "react-native";
import { Text } from "@/components/common/Text";
import { TV_DETAIL_OVERVIEW_MAX_WIDTH_RATIO } from "@/constants/TVDetailLayout";
import {
  TV_LINE_HEIGHT,
  useScaledTVTypography,
} from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useTVModalFocusRestore } from "@/hooks/useTVModalFocusRestore";
import { useInactivity } from "@/providers/InactivityProvider";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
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
  const navigation = useNavigation();
  const typography = useScaledTVTypography();
  const { width: windowWidth } = useWindowDimensions();
  const [truncated, setTruncated] = useState(false);
  const clipped = useRef(false);
  // The open dialog hands the focus back to the preview: one that got short
  // meanwhile stays focusable until the focus leaves it.
  const applyMeasurement = () => {
    if (clipped.current || store.get(tvOverviewModalAtom) === null)
      setTruncated(clipped.current);
  };
  const { resetInactivityTimer } = useInactivity();
  const { openerRef, armFocusRestore, hasTVPreferredFocus } =
    useTVModalFocusRestore();

  const open = () => {
    if (!navigation.isFocused() || store.get(tvOverviewModalAtom) !== null)
      return;
    store.set(tvOverviewModalAtom, text);
    try {
      router.push("/(auth)/tv-overview-modal");
    } catch (error) {
      store.set(tvOverviewModalAtom, null);
      throw error;
    }
    armFocusRestore();
  };

  const textStyle = {
    color: "#E5E7EB",
    fontSize: typography.body,
    lineHeight: typography.body * TV_LINE_HEIGHT,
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
          hasTVPreferredFocus={hasTVPreferredFocus}
          accessibilityRole={truncated ? "button" : undefined}
          focusable={truncated}
          onFocus={resetInactivityTimer}
          onBlur={applyMeasurement}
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
                onTextLayout={({ nativeEvent }) => {
                  clipped.current =
                    nativeEvent.lines.length > OVERVIEW_PREVIEW_LINES;
                  applyMeasurement();
                }}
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
