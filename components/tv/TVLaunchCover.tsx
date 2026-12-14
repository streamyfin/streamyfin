import { useAtomValue } from "jotai";
import { Image as NativeImage, Platform, StyleSheet } from "react-native";
import Animated, { FadeOut } from "react-native-reanimated";
import {
  TV_LAUNCH_BACKGROUND_COLOR,
  TV_LAUNCH_LOGO_SIZE_DP,
} from "@/constants/TVLaunch";
import { tvLaunchReadyAtom } from "@/utils/atoms/launch";

// Module-scope require so EAS archives and Metro always bundle the asset.
const TV_LAUNCH_LOGO = require("@/assets/images/tv-launch-logo.png");

/**
 * Matches the native `tv_launch_background` drawable (`#010101` + centered
 * 120dp Streamyfin mark) on Android TV until `useProtectedRoute` lands on the
 * right initial screen. Keeps signed-out launches from flashing the tab bar
 * once `withAndroidTVLaunchBackground` removes expo-splash-screen's pre-draw gate.
 */
export function TVLaunchCover() {
  const ready = useAtomValue(tvLaunchReadyAtom);

  if (!Platform.isTV || Platform.OS !== "android" || ready) {
    return null;
  }

  return (
    <Animated.View
      testID='tv-launch-cover'
      pointerEvents='none'
      accessible={false}
      importantForAccessibility='no-hide-descendants'
      style={styles.cover}
      exiting={FadeOut}
    >
      <NativeImage
        testID='tv-launch-logo'
        source={TV_LAUNCH_LOGO}
        // Android draws the same bundled drawable while the image pipeline decodes source.
        defaultSource={TV_LAUNCH_LOGO}
        fadeDuration={0}
        resizeMode='contain'
        style={styles.logo}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  cover: {
    ...StyleSheet.absoluteFill,
    zIndex: 9999,
    backgroundColor: TV_LAUNCH_BACKGROUND_COLOR,
    alignItems: "center",
    justifyContent: "center",
  },
  logo: {
    width: TV_LAUNCH_LOGO_SIZE_DP,
    height: TV_LAUNCH_LOGO_SIZE_DP,
  },
});
