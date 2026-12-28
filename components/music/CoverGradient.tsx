import { LinearGradient } from "expo-linear-gradient";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { MUSIC_COVER_TINT_TONES } from "@/constants/Music";
import { remoteTint } from "@/utils/remotePlayer/remoteTint";

/** How far the color runs on behind the songs under the header. */
const RUN_ON = 160;
/** Kept above the page for a list pulled down past its top. */
const OVERSCROLL = 600;
const FADE_MS = 250;

/**
 * The color of a cover behind the top of its page, fading to the page's black.
 * It fills the view it is in. Nothing is drawn until the color is read, so the
 * page never turns from one color to another; null, a cover without one, gets
 * the neutral the player has.
 */
export const CoverGradient = ({
  color,
}: {
  color: string | null | undefined;
}) => {
  if (color === undefined) return null;
  const { top, bottom } = remoteTint(color, MUSIC_COVER_TINT_TONES);
  return (
    <Animated.View
      testID='cover-gradient'
      entering={FadeIn.duration(FADE_MS)}
      pointerEvents='none'
      style={[StyleSheet.absoluteFill, { top: -OVERSCROLL, bottom: -RUN_ON }]}
    >
      <View style={{ height: OVERSCROLL, backgroundColor: top }} />
      <LinearGradient
        colors={[top, bottom, "black"]}
        locations={[0, 0.65, 1]}
        style={{ flex: 1 }}
      />
    </Animated.View>
  );
};
