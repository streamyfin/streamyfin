import { Ionicons } from "@expo/vector-icons";
import { type TouchableOpacityProps } from "react-native";
import { TouchableOpacity } from "react-native-css/components";
import { CHIP_HEIGHT } from "@/components/common/ChipRow";
import { useFilterReset } from "@/hooks/useFilterReset";
import type { SortByOption, SortOption } from "@/utils/atoms/filters";

interface Props extends TouchableOpacityProps {
  /** See useSavedFiltersId. A collection saves nothing, and gives its id. */
  savedId: string;
  sortOptions: readonly SortOption[];
  /** The sort the library opens on, when it is not Name. */
  defaultSortBy?: SortByOption;
}

export const ResetFiltersButton: React.FC<Props> = ({
  savedId,
  sortOptions,
  defaultSortBy,
  ...props
}) => {
  const { hasActiveFilters, resetAllFilters } = useFilterReset(
    savedId,
    sortOptions,
    defaultSortBy,
  );

  if (!hasActiveFilters) {
    return null;
  }

  return (
    <TouchableOpacity
      className='bg-purple-600 rounded-full items-center justify-center mr-2'
      style={{ width: CHIP_HEIGHT, height: CHIP_HEIGHT }}
      {...props}
      // After the spread so a forwarded onPress can't disable the reset.
      onPress={resetAllFilters}
    >
      <Ionicons name='close' size={20} color='white' />
    </TouchableOpacity>
  );
};
