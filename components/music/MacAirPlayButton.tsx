import { Platform, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { RoutePickerView } from "@/modules/system-volume/RoutePickerView";

// The system glyph is drawn small: scaled up to the size the screen gave it before the output sheet.
const GLYPH_SIZE = 24;
const GLYPH_SCALE = 2.8;

type Props = {
  /** The picker's side in points, before the scale. */
  size?: number;
  /** How much the system glyph is scaled up within it. */
  scale?: number;
  tintColor?: string;
  /** The glyph while an AirPlay route is in use. */
  activeTintColor?: string;
};

/**
 * AirPlay on the Mac, where the output sheet that holds it elsewhere is not
 * built: the system picker alone, as the now playing screen had it before.
 * The defaults are the music player's; a row of smaller controls passes its own.
 */
export const MacAirPlayButton = ({
  size = GLYPH_SIZE,
  scale = GLYPH_SCALE,
  tintColor = "#666666",
  activeTintColor = Colors.primary,
}: Props) => {
  if (!(Platform.OS === "ios" && Platform.isMacCatalyst) || !RoutePickerView) {
    return null;
  }
  return (
    <View style={{ transform: [{ scale }] }}>
      <RoutePickerView
        style={{ width: size, height: size }}
        tintColor={tintColor}
        activeTintColor={activeTintColor}
      />
    </View>
  );
};
