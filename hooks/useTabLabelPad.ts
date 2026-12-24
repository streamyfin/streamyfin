import { useAtomValue } from "jotai";
import { useWindowDimensions } from "react-native";
import { PLAYER_PANEL_RESERVE } from "@/constants/PlayerPanel";
import { tabLabelsCutWidthsAtom } from "@/utils/atoms/tabBar";
import { tabsAreCapsule, usePlayerPanelFits } from "@/utils/player/playerPanel";
import { padTabLabel, tabLabelPad } from "@/utils/tabs/tabLabelPad";

/**
 * Widens the labels of a couched iPad's tab capsule to the room beside the
 * player panel. Everywhere else a label comes back as it is.
 */
export const useTabLabelPad = (
  labels: string[],
): ((label: string) => string) => {
  const { width } = useWindowDimensions();
  const fits = usePlayerPanelFits();
  const cut = useAtomValue(tabLabelsCutWidthsAtom).includes(width);
  const pad =
    tabsAreCapsule && fits && !cut
      ? tabLabelPad({ barWidth: width - PLAYER_PANEL_RESERVE, labels })
      : 0;
  return (label) => padTabLabel(label, pad);
};
