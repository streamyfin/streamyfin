import { HeaderHeightContext } from "expo-router/react-navigation";
import { useContext } from "react";
import { Platform } from "react-native";
import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";

/**
 * Where the chips of a `ChipTabBar` start and end, from the top of the page.
 * What stands on the page beside its list keeps clear of them with this; the
 * list itself takes `useChipTabsList`.
 */
export const useChipTabsInset = () => {
  // Not useHeaderHeight, which throws where there is no header.
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  // iOS draws the page under its transparent header, Android below its own.
  const top = Platform.OS === "ios" ? headerHeight : 0;
  return { top, bottom: top + CHIP_ROW_HEIGHT };
};
