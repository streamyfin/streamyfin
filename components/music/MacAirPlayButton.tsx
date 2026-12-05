import { Platform, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { RoutePickerView } from "@/modules/system-volume/RoutePickerView";

// The system glyph is drawn small: scaled up to the size the screen gave it before the output sheet.
const GLYPH_SIZE = 24;
const GLYPH_SCALE = 2.8;

/**
 * AirPlay on the Mac, where the output sheet that holds it elsewhere is not
 * built: the system picker alone, as the now playing screen had it before.
 */
export const MacAirPlayButton = () => {
  if (!(Platform.OS === "ios" && Platform.isMacCatalyst) || !RoutePickerView) {
    return null;
  }
  return (
    <View style={{ transform: [{ scale: GLYPH_SCALE }] }}>
      <RoutePickerView
        style={{ width: GLYPH_SIZE, height: GLYPH_SIZE }}
        tintColor='#666666'
        activeTintColor={Colors.primary}
      />
    </View>
  );
};
