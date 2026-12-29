import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";
import { useAdjustedListBottomInset } from "@/hooks/useSafeAreaInsets";

/** Room for the last row above the mini player. */
const LIST_PADDING_BOTTOM = 100;

/**
 * The list of a page under a `ChipTabBar`: the bar floats, so the page scrolls
 * behind it and starts its content below it.
 *
 * iOS places the list below the header by itself, and only blurs what scrolls
 * under the header of a list it placed.
 */
export const useChipTabsList = () => ({
  listProps: {
    contentInsetAdjustmentBehavior: "automatic",
    scrollIndicatorInsets: { top: CHIP_ROW_HEIGHT },
  } as const,
  paddingTop: CHIP_ROW_HEIGHT,
  paddingBottom: useAdjustedListBottomInset() + LIST_PADDING_BOTTOM,
});
