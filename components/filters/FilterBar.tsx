import { type ReactElement, useEffect, useRef } from "react";
import { FlatList, View } from "react-native";
import { CHIP_GAP } from "@/components/common/ChipRow";
import { selectedFirst } from "@/utils/selectedFirst";

const PADDING_HORIZONTAL = 16;
const PADDING_VERTICAL = 16;
/** Under a row of chips, which has its own space below it. */
const PADDING_BELOW_TABS = 4;

export interface FilterBarChip {
  key: string;
  component: ReactElement;
  /** The filter is in use. Not set for a sort, which always has a choice. */
  active?: boolean;
}

interface Props {
  /** Stands first, whatever is in use. */
  reset: ReactElement;
  chips: FilterBarChip[];
  /** The bar stands right under a `ChipRow`. */
  belowTabs?: boolean;
}

/** The row of filter chips above a grid. The filters in use come first. */
export const FilterBar = ({ reset, chips, belowTabs = false }: Props) => {
  const listRef = useRef<FlatList<FilterBarChip>>(null);
  const ordered = selectedFirst(chips, ({ active }) => !!active);
  const activeKeys = chips
    .filter(({ active }) => active)
    .map(({ key }) => key)
    .join();

  // A chip picked further along moves to the start, so the row follows it.
  const shownKeys = useRef(activeKeys);
  useEffect(() => {
    if (shownKeys.current === activeKeys) return;
    shownKeys.current = activeKeys;
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [activeKeys]);

  return (
    <FlatList
      ref={listRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{
        paddingHorizontal: PADDING_HORIZONTAL,
        paddingTop: belowTabs ? PADDING_BELOW_TABS : PADDING_VERTICAL,
        paddingBottom: PADDING_VERTICAL,
      }}
      ListHeaderComponent={reset}
      data={ordered}
      renderItem={({ item }) => (
        <View style={{ marginRight: CHIP_GAP }}>{item.component}</View>
      )}
      keyExtractor={(item) => item.key}
    />
  );
};
