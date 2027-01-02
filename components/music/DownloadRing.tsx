import { ActivityIndicator, View } from "react-native";
import ProgressCircle from "@/components/ProgressCircle";
import { Colors } from "@/constants/Colors";

/** The ring's stroke, as a share of its size. */
const STROKE_RATIO = 0.14;
/** What is left of the ring, over any background. */
const RING_TRACK = "rgba(255, 255, 255, 0.25)";

interface Props {
  size: number;
  /** 0 to 100. */
  percent: number;
  /** On a colored page purple is hard to see. */
  color?: string;
}

/** A song or an album on its way to the phone: a spinner until the first bytes, then how far. */
export const DownloadRing = ({
  size,
  percent,
  color = Colors.primary,
}: Props) => (
  <View
    testID='download-ring'
    accessibilityRole='progressbar'
    accessibilityValue={{ min: 0, max: 100, now: percent }}
    style={{ width: size, height: size }}
    className='items-center justify-center'
  >
    {percent > 0 ? (
      <ProgressCircle
        size={size}
        fill={percent}
        width={size * STROKE_RATIO}
        tintColor={color}
        backgroundColor={RING_TRACK}
      />
    ) : (
      <ActivityIndicator size={size} color={color} />
    )}
  </View>
);
