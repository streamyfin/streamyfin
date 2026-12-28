import { useNavigation } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";

/**
 * For a page that opens on a loader: gives its list the soft blur under the
 * header that `stackScreenOptions` asks for.
 *
 * react-native-screens hands that blur to the scroll view it finds as the page
 * opens, and again only when the option changes. A list that comes later is
 * left with the system's own, which ends in a hard line under the title.
 */
export const useSoftHeaderEdge = (isListShown: boolean) => {
  const navigation = useNavigation();
  useEffect(() => {
    if (Platform.OS !== "ios" || Platform.isTV) return;
    navigation.setOptions({
      scrollEdgeEffects: { top: isListShown ? "soft" : "automatic" },
    });
  }, [navigation, isListShown]);
};
