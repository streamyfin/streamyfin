import { View } from "react-native";
import { Colors } from "@/constants/Colors";
import {
  CARD_LAYOUTS,
  type CardKind,
  rowCardHeight,
  rowCardWidth,
} from "./CardData";

/** Placeholder cards shown while a row loads, sized like the real ones. */
export const CardRowSkeleton: React.FC<{
  kind: CardKind;
  /** Shape of the artwork to come, when it isn't the kind's own. */
  aspectRatio?: number;
  count?: number;
}> = ({ kind, aspectRatio, count = 3 }) => {
  const layout = CARD_LAYOUTS[kind];

  return (
    <View
      style={{
        flexDirection: "row",
        gap: layout.spacing,
        paddingHorizontal: layout.contentInset,
        paddingVertical: layout.verticalPadding,
      }}
    >
      {Array.from({ length: count }, (_, i) => i).map((i) => (
        <View
          key={i}
          style={{
            width: rowCardWidth(kind, aspectRatio),
            height: rowCardHeight(kind, aspectRatio),
            borderRadius: layout.cornerRadius,
            backgroundColor: Colors.surface,
          }}
        />
      ))}
    </View>
  );
};
