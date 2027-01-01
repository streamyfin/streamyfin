import { BlurView } from "expo-blur";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  Easing,
  Platform,
  ScrollView,
  StyleSheet,
  TVFocusGuideView,
  type ViewInstance,
} from "react-native";
import { Text } from "@/components/common/Text";
import { TVUserSwitchEntry } from "@/components/login/TVUserSwitchEntry";
import { TVUserCard } from "@/components/tv/TVUserCard";
import { TVSheetTiming } from "@/constants/TVSheet";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { userAtom } from "@/utils/atoms/api";
import {
  leaveTVUserSwitchEntry,
  tvUserSwitchEntryAtom,
  tvUserSwitchModalAtom,
} from "@/utils/atoms/tvUserSwitchModal";
import { requestTVFocus } from "@/utils/requestTVFocus";
import type { SavedServerAccount } from "@/utils/secureCredentials";
import { store } from "@/utils/store";
import { createSubmission } from "@/utils/submission";
import { isRemovingAccount } from "@/utils/tvAccountRemoval";

// Specs: hooks/useTVUserSwitchModal.test.tsx and, for its steps on Apple TV,
// hooks/useTVUserSwitchEntry.test.tsx. They cannot sit next to this file, Expo
// Router turns everything under app/ into a route.
export default function TVUserSwitchModalPage() {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const router = useRouter();
  const modalState = useAtomValue(tvUserSwitchModalAtom);
  const userId = useAtomValue(userAtom)?.Id;

  const [isReady, setIsReady] = useState(false);
  const entry = useAtomValue(tvUserSwitchEntryAtom);
  // The card the focus comes back to once its step is gone, on Apple TV, then
  // those after it: "Forgot PIN?" can take it away, and others before it.
  const [focusOrder, setFocusOrder] = useState<string[]>([]);
  const focusCardRef = useRef<ViewInstance>(null);
  const accounts = modalState?.accounts;
  const focusedId = focusOrder.find((id) =>
    accounts?.some(({ userId }) => userId === id),
  );
  // None of them left: the last card. None opened yet: the first.
  const focusedCard = focusedId
    ? (accounts ?? []).findIndex(({ userId }) => userId === focusedId)
    : focusOrder.length > 0
      ? (accounts?.length ?? 1) - 1
      : 0;
  // Apple TV drops a focus request made inside a modal route, and gives the
  // focus of a card that went to the first one left. Until the right card has
  // it, no other can take it.
  const [focusedUserId, setFocusedUserId] = useState<string>();
  const isFocusedCardGone =
    Platform.OS === "ios" &&
    focusedUserId !== undefined &&
    !accounts?.some(({ userId }) => userId === focusedUserId);

  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const sheetTranslateY = useRef(new Animated.Value(200)).current;
  // Android TV can deliver one remote select twice in the same JS batch
  // (react-native-tvos#110/#138, see useAppRouter): the sheet closes once, or
  // the second router.back() pops the screen under it as well.
  const submission = useRef(createSubmission()).current;

  // Animate in on mount and cleanup atom on unmount
  useEffect(() => {
    submission.show();
    overlayOpacity.setValue(0);
    sheetTranslateY.setValue(200);

    Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 1,
        duration: TVSheetTiming.fadeInMs,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(sheetTranslateY, {
        toValue: 0,
        duration: TVSheetTiming.slideInMs,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();

    // Delay focus setup to allow layout
    const timer = setTimeout(
      () => setIsReady(true),
      TVSheetTiming.contentDelayMs,
    );
    return () => {
      clearTimeout(timer);
      submission.dismiss();
      // Clear the atom on unmount to prevent stale callbacks from being retained
      leaveTVUserSwitchEntry();
      store.set(tvUserSwitchModalAtom, null);
    };
  }, [overlayOpacity, sheetTranslateY, submission]);

  // Request focus on the card when ready, and again once one has gone: the
  // focus was on it.
  // biome-ignore lint/correctness/useExhaustiveDependencies(accounts): asks for the focus again once a card has gone
  useEffect(() => {
    if (isReady && !entry && focusCardRef.current) {
      const timer = setTimeout(() => {
        requestTVFocus(focusCardRef.current);
      }, TVSheetTiming.focusDelayMs);
      return () => clearTimeout(timer);
    }
  }, [isReady, entry, accounts]);

  const close = useCallback(
    (account?: SavedServerAccount) => {
      if (!modalState || !submission.dismiss()) return;
      // A step that is up on Apple TV has its own route over this one. Both
      // go: router.back() would only take the step.
      const isStepOver =
        Platform.OS === "ios" && store.get(tvUserSwitchEntryAtom) !== null;
      if (account) modalState.onAccountSelect(account);
      store.set(tvUserSwitchModalAtom, null);
      if (isStepOver) router.dismiss(2);
      else router.back();
    },
    [modalState, router, submission],
  );

  // Back can return to the cards while a password login is still in flight.
  useEffect(() => {
    if (modalState && userId && userId !== modalState.currentUserId) close();
  }, [modalState, userId, close]);

  // Every other account was forgotten: nobody is left to switch to.
  useEffect(() => {
    if (!modalState || entry) return;
    const { accounts, currentUserId } = modalState;
    if (accounts.every(({ userId }) => userId === currentUserId)) close();
  }, [modalState, entry, close]);

  const handleBack = () => {
    // A PIN check can finish after Back, even after another card opens.
    if (entry) leaveTVUserSwitchEntry();
    else close();
    return true;
  };
  useTVBackPress(handleBack, [entry, close]);

  const handleSelect = (account: SavedServerAccount, index: number) => {
    if (!modalState) return;
    if (isRemovingAccount(modalState.serverUrl, account.userId)) return;
    if (account.securityType === "none") {
      close(account);
      return;
    }
    if (store.get(tvUserSwitchEntryAtom)) return;
    store.set(tvUserSwitchEntryAtom, {
      account,
      submission: createSubmission(),
      onDone: close,
    });
    // Menu closes the top route whole on Apple TV, without asking JavaScript,
    // so the step takes a route of its own over this one.
    if (Platform.OS === "ios") {
      setFocusOrder(
        modalState.accounts.slice(index).map(({ userId }) => userId),
      );
      router.push("/(auth)/tv-user-switch-entry-modal");
    }
  };

  // If no modal state, just return null
  if (!modalState) {
    return null;
  }

  // Back reaches JavaScript on Android TV, where a closed modal route would
  // also leave nothing focused: the step takes the place of the cards there.
  if (entry && Platform.OS !== "ios") {
    return <TVUserSwitchEntry onBack={handleBack} />;
  }

  return (
    <Animated.View style={[styles.overlay, { opacity: overlayOpacity }]}>
      <Animated.View
        style={[
          styles.sheetContainer,
          { transform: [{ translateY: sheetTranslateY }] },
        ]}
      >
        <BlurView intensity={80} tint='dark' style={styles.blurContainer}>
          <TVFocusGuideView
            autoFocus
            trapFocusUp
            trapFocusDown
            trapFocusLeft
            trapFocusRight
            style={styles.content}
          >
            <Text style={[styles.title, { fontSize: typography.callout }]}>
              {t("home.settings.switch_user.title")}
            </Text>
            <Text style={[styles.subtitle, { fontSize: typography.callout }]}>
              {modalState.serverName}
            </Text>
            {isReady && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.scrollView}
                contentContainerStyle={styles.scrollContent}
              >
                {modalState.accounts.map((account, index) => {
                  const isCurrent = account.userId === modalState.currentUserId;
                  return (
                    <TVUserCard
                      key={account.userId}
                      ref={index === focusedCard ? focusCardRef : undefined}
                      username={account.username}
                      securityType={account.securityType}
                      hasTVPreferredFocus={index === focusedCard}
                      isCurrent={isCurrent}
                      focusable={!isFocusedCardGone || index === focusedCard}
                      onFocus={() => setFocusedUserId(account.userId)}
                      onPress={() => handleSelect(account, index)}
                    />
                  );
                })}
              </ScrollView>
            )}
          </TVFocusGuideView>
        </BlurView>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "flex-end",
  },
  sheetContainer: {
    width: "100%",
  },
  blurContainer: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: "hidden",
  },
  content: {
    paddingTop: 24,
    paddingBottom: 50,
    overflow: "visible",
  },
  title: {
    fontWeight: "500",
    color: "rgba(255,255,255,0.6)",
    marginBottom: 4,
    paddingHorizontal: 48,
    textTransform: "uppercase",
    letterSpacing: 1,
  },
  subtitle: {
    color: "rgba(255,255,255,0.4)",
    marginBottom: 16,
    paddingHorizontal: 48,
  },
  scrollView: {
    overflow: "visible",
  },
  scrollContent: {
    paddingHorizontal: 48,
    paddingVertical: 20,
    gap: 16,
  },
});
