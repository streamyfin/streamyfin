import { BlurView } from "expo-blur";
import { useIsFocused } from "expo-router";
import {
  type ComponentType,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  type ScrollViewProps,
  TVFocusGuideView,
  TVTextScrollView,
  useWindowDimensions,
  type ViewInstance,
} from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import {
  TV_OVERVIEW_MODAL_MAX_HEIGHT_RATIO,
  TV_OVERVIEW_MODAL_WIDTH_RATIO,
} from "@/constants/TVDetailLayout";
import { TVSheetTiming } from "@/constants/TVSheet";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { useTVEventHandler } from "@/hooks/useTVEventHandler";
import { useInactivity } from "@/providers/InactivityProvider";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";
import { store } from "@/utils/store";
import { createSubmission } from "@/utils/submission";

// react-native-tvos types its props as `typeof ScrollView`, a function, so
// `children` and `style` are lost. It is a ScrollView at runtime.
const TextScrollView =
  TVTextScrollView as unknown as ComponentType<ScrollViewProps>;

export default function TVOverviewModal() {
  const { t } = useTranslation();
  const router = useRouter();
  const isFocused = useIsFocused();
  const [text] = useState(() => store.get(tvOverviewModalAtom));
  const typography = useScaledTVTypography();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const submission = useRef(createSubmission()).current;
  const { resetInactivityTimer } = useInactivity();

  // Reading moves no focus, so nothing else here tells the inactivity timer that
  // the remote is in use. A swipe on tvOS sends no key: onScroll covers it.
  useTVEventHandler(resetInactivityTimer);

  useEffect(() => {
    submission.show();
    store.set(tvOverviewModalAtom, text);
    return () => {
      submission.dismiss();
      store.set(tvOverviewModalAtom, null);
    };
  }, [submission, text]);

  // Android TV leaves the focus on the opener behind a transparent route, and
  // the text only scrolls while it holds the focus. Covered by
  // components/tv/TVOverviewModal.focus.test.tsx.
  const guideRef = useRef<ViewInstance>(null);
  useEffect(() => {
    const timer = setTimeout(
      () => requestTVFocus(guideRef.current),
      TVSheetTiming.contentDelayMs + TVSheetTiming.focusDelayMs,
    );
    return () => clearTimeout(timer);
  }, []);

  const close = useCallback(() => {
    if (submission.dismiss()) router.back();
  }, [router, submission]);

  useTVBackPress(() => {
    if (!isFocused || !text) return false;
    close();
    return true;
  }, [close, isFocused, text]);

  if (!text) return null;

  return (
    <TVFocusGuideView
      // @ts-expect-error The guide forwards its ref, its type leaves it out.
      ref={guideRef}
      autoFocus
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
          backgroundColor: Colors.surfaceTranslucent,
          padding: scaleSize(28),
          borderRadius: scaleSize(16),
          gap: scaleSize(16),
          overflow: "hidden",
        }}
      >
        <Text accessibilityRole='header' style={{ fontSize: typography.title }}>
          {t("item_card.overview")}
        </Text>
        <TextScrollView
          onScroll={resetInactivityTimer}
          scrollEventThrottle={1000}
          style={{ flexGrow: 0, flexShrink: 1 }}
        >
          <Text style={{ fontSize: typography.body }}>{text}</Text>
        </TextScrollView>
      </BlurView>
    </TVFocusGuideView>
  );
}
