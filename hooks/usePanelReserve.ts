import { useAtomValue } from "jotai";
import { PLAYER_PANEL_RESERVE } from "@/constants/PlayerPanel";
import { playerPanelShownAtom } from "@/utils/atoms/playerPanel";

/** What the page gives up at its end to the player's panel of a couched iPad: 0 with none up. */
export const usePanelReserve = (): number =>
  useAtomValue(playerPanelShownAtom) ? PLAYER_PANEL_RESERVE : 0;
