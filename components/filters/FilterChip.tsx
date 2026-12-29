import type { ReactElement } from "react";
import { TouchableOpacity } from "react-native";
import { View } from "react-native-css/components";
import {
  CHIP_HEIGHT,
  CHIP_PADDING_HORIZONTAL,
} from "@/components/common/ChipRow";
import { Text } from "@/components/common/Text";

/** Not filled, so the row that filters is not taken for the tabs above it. */
const UNUSED_CHIP = "border border-neutral-700";

interface Props {
  title: string;
  /** What it does, for a screen reader, where the title alone does not say. */
  label?: string;
  icon?: ReactElement;
  /** In use: the list is not the one the page opens on. */
  active: boolean;
  /** Opens nothing. */
  dimmed?: boolean;
  onPress: () => void;
}

/** A chip of the `FilterBar`. */
export const FilterChip: React.FC<Props> = ({
  title,
  label,
  icon,
  active,
  dimmed = false,
  onPress,
}) => (
  <TouchableOpacity
    accessibilityRole='button'
    accessibilityLabel={label}
    accessibilityState={{ selected: active }}
    onPress={onPress}
  >
    <View
      style={{
        height: CHIP_HEIGHT,
        paddingHorizontal: CHIP_PADDING_HORIZONTAL,
      }}
      className={`rounded-full flex-row items-center gap-x-1.5 ${
        active ? "bg-purple-600" : UNUSED_CHIP
      } ${dimmed ? "opacity-50" : ""}`}
    >
      <Text className='text-sm font-semibold'>{title}</Text>
      {icon}
    </View>
  </TouchableOpacity>
);
