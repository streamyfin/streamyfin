import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";
import { useClearHeader } from "@/hooks/useClearHeader";

/**
 * The list of a Live TV tab: on Android it starts below the header and the
 * tabs, which both float over it. Elsewhere the tabs have a place of their own.
 */
export const useLiveTvTabsList = () => {
  const { inset, onScroll } = useClearHeader();
  return { inset: inset > 0 ? inset + CHIP_ROW_HEIGHT : 0, onScroll };
};
