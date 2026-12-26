import { Ionicons } from "@expo/vector-icons";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  Pressable,
  StyleSheet,
  TVFocusGuideView,
  View,
  type ViewInstance,
} from "react-native";
import { Text } from "@/components/common/Text";
import { useTVFocusAnimation } from "@/components/tv/hooks/useTVFocusAnimation";
import { useScaledTVTypography } from "@/constants/TVTypography";

interface TVGuidePageNavigationProps {
  currentPage: number;
  totalPages: number;
  onPrevious: () => void;
  onNext: () => void;
  disabled?: boolean;
  extendFocusArea?: boolean;
  takesFocus?: boolean;
  prevButtonRefSetter?: (ref: ViewInstance | null) => void;
}

interface NavButtonProps {
  onPress: () => void;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  isDisabled: boolean;
  disabled?: boolean;
  hasTVPreferredFocus?: boolean;
  refSetter?: (ref: ViewInstance | null) => void;
}

const NavButton: React.FC<NavButtonProps> = ({
  onPress,
  icon,
  label,
  isDisabled,
  disabled = false,
  hasTVPreferredFocus = false,
  refSetter,
}) => {
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({
      scaleAmount: 1.05,
      duration: 120,
    });

  const visuallyDisabled = isDisabled || disabled;

  const handlePress = () => {
    if (!visuallyDisabled) {
      onPress();
    }
  };

  return (
    <Pressable
      ref={refSetter}
      onPress={handlePress}
      onFocus={handleFocus}
      onBlur={handleBlur}
      hasTVPreferredFocus={hasTVPreferredFocus}
      focusable={!disabled}
    >
      <Animated.View
        style={[
          styles.navButton,
          animatedStyle,
          {
            backgroundColor: focused ? "#FFFFFF" : "rgba(255, 255, 255, 0.1)",
            opacity: visuallyDisabled ? 0.3 : 1,
          },
        ]}
      >
        <Ionicons
          name={icon}
          size={20}
          color={focused ? "#000000" : "#FFFFFF"}
        />
        <Text
          style={[
            styles.navButtonText,
            {
              fontSize: typography.callout,
              color: focused ? "#000000" : "#FFFFFF",
            },
          ]}
        >
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
};

export const TVGuidePageNavigation: React.FC<TVGuidePageNavigationProps> = ({
  currentPage,
  totalPages,
  onPrevious,
  onNext,
  disabled = false,
  extendFocusArea = false,
  takesFocus = false,
  prevButtonRefSetter,
}) => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const [nextButtonRef, setNextButtonRef] = useState<ViewInstance | null>(null);
  // Once shown, the row stays when a single page is left: with a button focused,
  // removing it would make Android TV focus the first tab, which opens.
  const [shown, setShown] = useState(totalPages > 1);
  if (totalPages > 1 && !shown) setShown(true);
  if (!shown) return null;

  const pageText = (
    <Text style={[styles.pageText, { fontSize: typography.callout }]}>
      {t("live_tv.page_of", { current: currentPage, total: totalPages })}
    </Text>
  );

  return (
    <View style={styles.container}>
      <View style={styles.buttonsContainer}>
        <NavButton
          onPress={onPrevious}
          icon='chevron-back'
          label={t("live_tv.previous")}
          isDisabled={currentPage <= 1}
          disabled={disabled}
          hasTVPreferredFocus={takesFocus}
          refSetter={prevButtonRefSetter}
        />

        <NavButton
          onPress={onNext}
          icon='chevron-forward'
          label={t("live_tv.next")}
          isDisabled={currentPage >= totalPages}
          disabled={disabled}
          refSetter={extendFocusArea ? setNextButtonRef : undefined}
        />
      </View>

      {/* Keep the guide beside the buttons so Down can leave the paging row. */}
      {extendFocusArea && nextButtonRef && !disabled ? (
        <TVFocusGuideView
          destinations={[nextButtonRef]}
          style={styles.pageTextFocusArea}
        >
          {pageText}
        </TVFocusGuideView>
      ) : (
        pageText
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 16,
  },
  buttonsContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  navButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 8,
  },
  navButtonText: {
    fontWeight: "600",
  },
  pageTextFocusArea: {
    flex: 1,
    alignSelf: "stretch",
    alignItems: "flex-end",
    justifyContent: "center",
  },
  pageText: {
    color: "rgba(255, 255, 255, 0.6)",
  },
});
