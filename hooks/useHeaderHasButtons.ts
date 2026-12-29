import { useAtomValue } from "jotai";
import { playerPanelShownAtom } from "@/utils/atoms/playerPanel";

/**
 * Whether a header with the Cast button still has a button to show: that one is the player's panel's while the panel is
 * up. With none left the page gives no `headerRight`, for iOS draws its glass around an empty one.
 */
export const useHeaderHasButtons = (others = false): boolean =>
  !useAtomValue(playerPanelShownAtom) || others;
