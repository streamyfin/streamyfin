import { BlurView } from "expo-blur";
import { useIsFocused } from "expo-router";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  ScrollView,
  type ScrollViewInstance,
  TVFocusGuideView,
  useWindowDimensions,
} from "react-native";
import { Text } from "@/components/common/Text";
import { TVButton } from "@/components/tv/TVButton";
import {
  TV_OVERVIEW_MODAL_MAX_HEIGHT_RATIO,
  TV_OVERVIEW_MODAL_WIDTH_RATIO,
} from "@/constants/TVDetailLayout";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { useTVEventHandler } from "@/hooks/useTVEventHandler";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
import { scaleSize } from "@/utils/scaleSize";
import { store } from "@/utils/store";
import { createSubmission } from "@/utils/submission";

export default function TVOverviewModal() {
  const { t } = useTranslation();
  const router = useRouter();
  const isFocused = useIsFocused();
  const text = useAtomValue(tvOverviewModalAtom);
  const typography = useScaledTVTypography();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const submission = useRef(createSubmission()).current;
  const scrollRef = useRef<ScrollViewInstance>(null);
  const scroll = useRef({ offset: 0, contentHeight: 0, viewportHeight: 0 });

  useEffect(() => {
    submission.show();
    return () => {
      submission.dismiss();
      store.set(tvOverviewModalAtom, null);
    };
  }, [submission]);

  const close = useCallback(() => {
    if (submission.dismiss()) router.back();
  }, [router, submission]);

  useTVBackPress(() => {
    if (!isFocused || !text) return false;
    close();
    return true;
  }, [close, isFocused, text]);

  // Keep focus on Close while the D-pad scrolls the text on either TV platform.
  useTVEventHandler(({ eventType, eventKeyAction }) => {
    if (!isFocused || eventKeyAction === 0) return;
    const down = eventType === "down" || eventType === "swipeDown";
    const up = eventType === "up" || eventType === "swipeUp";
    if (!down && !up) return;

    const position = scroll.current;
    const maxOffset = Math.max(
      0,
      position.contentHeight - position.viewportHeight,
    );
    const step = position.viewportHeight / 2;
    const nextOffset = position.offset + (down ? step : -step);
    position.offset = Math.min(maxOffset, Math.max(0, nextOffset));
    scrollRef.current?.scrollTo({ y: position.offset, animated: true });
  });

  if (!text) return null;

  return (
    <TVFocusGuideView
      trapFocusUp
      trapFocusDown
      trapFocusLeft
      trapFocusRight
      style={{
        flex: 1,
        justifyContent: "center",
        alignItems: "center",
        backgroundColor: "rgba(0,0,0,0.7)",
      }}
    >
      <BlurView
        accessibilityViewIsModal
        intensity={80}
        tint='dark'
        style={{
          width: windowWidth * TV_OVERVIEW_MODAL_WIDTH_RATIO,
          maxHeight: windowHeight * TV_OVERVIEW_MODAL_MAX_HEIGHT_RATIO,
          backgroundColor: "rgba(24,24,24,0.95)",
          padding: scaleSize(28),
          borderRadius: scaleSize(16),
          gap: scaleSize(16),
          overflow: "hidden",
        }}
      >
        <Text accessibilityRole='header' style={{ fontSize: typography.title }}>
          {t("item_card.overview")}
        </Text>
        <ScrollView
          ref={scrollRef}
          focusable={false}
          scrollEnabled={false}
          style={{ flexGrow: 0, flexShrink: 1 }}
          onLayout={({ nativeEvent }) => {
            scroll.current.viewportHeight = nativeEvent.layout.height;
          }}
          onContentSizeChange={(_, height) => {
            scroll.current.contentHeight = height;
          }}
        >
          <Text style={{ fontSize: typography.body }}>{text}</Text>
        </ScrollView>
        <TVButton variant='glass' hasTVPreferredFocus onPress={close}>
          <Text style={{ fontSize: typography.callout }}>
            {t("common.close")}
          </Text>
        </TVButton>
      </BlurView>
    </TVFocusGuideView>
  );
}
