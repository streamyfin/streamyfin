import { FontAwesome, Ionicons } from "@expo/vector-icons";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { TouchableOpacity, View, type ViewProps } from "react-native";
import {
  CHIP_HEIGHT,
  CHIP_PADDING_HORIZONTAL,
} from "@/components/common/ChipRow";
import { Text } from "@/components/common/Text";
import { useGlobalModal } from "@/providers/GlobalModalProvider";
import { FilterSheetContent } from "./FilterSheetContent";

/** Not filled, so the row that filters is not taken for the tabs above it. */
const UNUSED_CHIP = "border border-neutral-700";

interface FilterButtonProps<T> extends ViewProps {
  id: string;
  values: T[];
  title: string;
  set: (value: T[]) => void;
  renderItemLabel: (item: T) => string;
  multiple?: boolean;
  icon?: "filter" | "sort";
  /** In use. For a sort, which always has a value: not the one it opens on. */
  active?: boolean;
}

// One or the other: a chip given neither would render and never open.
type FilterSource<T> =
  | {
      queryKey: string;
      queryFn: (params: any) => Promise<any>;
      options?: undefined;
    }
  // Options the caller already holds. The query is skipped.
  | { options: T[]; queryKey?: undefined; queryFn?: undefined };

export const FilterButton = <T,>({
  id,
  queryFn,
  options,
  queryKey,
  set,
  values, // selected values
  title,
  renderItemLabel,
  multiple = false,
  icon = "filter",
  active = values.length > 0,
  ...props
}: FilterButtonProps<T> & FilterSource<T>) => {
  const { showModal, hideModal } = useGlobalModal();
  const chipId = useId();

  const { data } = useQuery<T[]>({
    // Not the title, which is in the app's language: after a change of
    // language the chip finds the options it cached, offline too.
    queryKey: ["filters", queryKey, id],
    // Not undefined: React Query logs a missing queryFn on every render, even
    // for a disabled query. The token also disables it.
    queryFn: queryFn ?? skipToken,
    staleTime: 0,
    enabled: !!id && !!queryFn && !!queryKey,
  });
  const filters = options ?? data;

  // Written by the list too, not only by a render: a chip that its page builds
  // again on a choice never renders with it, and an opening list reads it here.
  const latestValues = useRef(values);
  latestValues.current = values;
  const apply = (next: T[]) => {
    latestValues.current = next;
    set(next);
  };

  const openSheet = () => {
    if (!filters?.length) return;
    showModal(
      <FilterSheetContent<T>
        // The modal swaps its content in place, and the list keeps the rows it
        // opened with: another chip's list must not inherit them. Not keyed by
        // the title, which two chips share in some languages.
        key={chipId}
        title={title}
        data={filters}
        initialValues={() => latestValues.current}
        set={apply}
        renderItemLabel={renderItemLabel}
        multiple={multiple}
        onClose={hideModal}
      />,
      // No snap points: the sheet grows with its options and stops at the
      // shared ceiling, so a two-entry sort order opens small.
    );
  };

  return (
    <TouchableOpacity
      accessibilityRole='button'
      accessibilityState={{ selected: active }}
      onPress={openSheet}
    >
      <View
        style={{
          height: CHIP_HEIGHT,
          paddingHorizontal: CHIP_PADDING_HORIZONTAL,
        }}
        className={`rounded-full flex-row items-center space-x-1.5 ${
          active ? "bg-purple-600" : UNUSED_CHIP
        } ${filters?.length === 0 ? "opacity-50" : ""}`}
        {...props}
      >
        <Text className='text-sm font-semibold'>{title}</Text>
        {icon === "filter" ? (
          <Ionicons
            name='filter'
            size={14}
            color='white'
            style={{ opacity: 0.5 }}
          />
        ) : (
          <FontAwesome
            name='sort'
            size={14}
            color='white'
            style={{ opacity: 0.5 }}
          />
        )}
      </View>
    </TouchableOpacity>
  );
};
