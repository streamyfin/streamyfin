import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";
import { useClearHeader } from "@/hooks/useClearHeader";
import { useAdjustedListBottomInset } from "@/hooks/useSafeAreaInsets";

/** Room for the last row above the mini player. */
const LIST_PADDING_BOTTOM = 100;

/**
 * The list of a page under a `ChipTabBar`: the bar floats, so the page scrolls
 * behind it and starts its content below it.
 *
 * iOS places the list below the header by itself, and only blurs what scrolls
 * under the header of a list it placed. Android's `paddingTop` has the header.
 */
export const useChipTabsList = () => {
  const { inset, onScroll } = useClearHeader();
  return {
    listProps: {
      contentInsetAdjustmentBehavior: "automatic",
      scrollIndicatorInsets: { top: CHIP_ROW_HEIGHT },
      onScroll,
    } as const,
    paddingTop: inset + CHIP_ROW_HEIGHT,
    paddingBottom: useAdjustedListBottomInset() + LIST_PADDING_BOTTOM,
  };
};
