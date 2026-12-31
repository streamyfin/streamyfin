import { Animated, Keyboard, Platform, TextInput, View } from "react-native";
import { useScaledTVSizes } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { TvSearchView } from "@/modules/tv-search";
import { useTVFocusAnimation } from "./hooks/useTVFocusAnimation";

// Height of the native search bar itself. The tvOS grid keyboard presents as
// its own overlay when the field is focused, so we only reserve the bar height
// here — not the whole keyboard. Tunable once seen on device.
const SEARCH_AREA_HEIGHT = 250;

/**
 * The field of a TV search: native tvOS SwiftUI `.searchable` on Apple TV, a
 * standard TextInput on Android TV (the native module is Apple-only).
 */
export const TVSearchField = ({
  placeholder,
  onChangeText,
  opensKeyboard = false,
}: {
  readonly placeholder: string;
  readonly onChangeText: (text: string) => void;
  /**
   * Android TV: types as soon as its page opens, and keeps the focus once the
   * keyboard closes. Apple TV's bar gets the focus as the first thing of the page.
   */
  readonly opensKeyboard?: boolean;
}) => {
  const typography = useScaledTVTypography();
  const sizes = useScaledTVSizes();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.02 });
  return Platform.OS === "ios" ? (
    <View style={{ marginBottom: 24, height: SEARCH_AREA_HEIGHT }}>
      {/* No horizontal margin here: the native tvOS search bar centers
          itself and renders a trailing "Hold to Dictate" hint. */}
      <TvSearchView
        style={{ width: "100%", height: "100%" }}
        placeholder={placeholder}
        onChangeText={(e) => onChangeText(e.nativeEvent.text)}
      />
    </View>
  ) : (
    <Animated.View
      style={[
        animatedStyle,
        { marginHorizontal: sizes.padding.horizontal, marginBottom: 24 },
      ]}
    >
      <TextInput
        testID='tv-search-field'
        style={{
          minHeight: 56,
          width: "100%",
          backgroundColor: "#262626",
          borderRadius: 12,
          borderWidth: 2,
          borderColor: focused ? "#FFFFFF" : "transparent",
          paddingHorizontal: 18,
          fontSize: typography.body,
          color: "#fff",
        }}
        placeholder={placeholder}
        placeholderTextColor='rgba(255,255,255,0.4)'
        onChangeText={onChangeText}
        onFocus={handleFocus}
        onBlur={handleBlur}
        defaultValue=''
        autoFocus={opensKeyboard}
        {...(opensKeyboard && {
          submitBehavior: "submit",
          onSubmitEditing: Keyboard.dismiss,
        })}
      />
    </Animated.View>
  );
};
