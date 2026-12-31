import { NavigationContext } from "expo-router/react-navigation";
import { useContext, useEffect } from "react";
import { StatusBar } from "react-native";

const darken = () => StatusBar.setBarStyle("dark-content");
const lighten = () => StatusBar.setBarStyle("light-content");

/**
 * Turns the clock and the status icons dark while this screen is the one shown.
 * The screen's own `statusBarStyle` is not enough: the stack does not look into
 * the tabs, so it left the clock white once the player had been open.
 */
export const useDarkClock = (isDark: boolean) => {
  const navigation = useContext(NavigationContext);
  useEffect(() => {
    if (!isDark) return;
    if (navigation?.isFocused() ?? true) darken();
    const stopFocus = navigation?.addListener("focus", darken);
    const stopBlur = navigation?.addListener("blur", lighten);
    return () => {
      stopFocus?.();
      stopBlur?.();
      lighten();
    };
  }, [isDark, navigation]);
};
