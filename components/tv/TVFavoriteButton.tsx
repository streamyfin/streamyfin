import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import React from "react";
import type { ViewInstance } from "react-native";
import { useFavorite } from "@/hooks/useFavorite";
import { scaleSize } from "@/utils/scaleSize";
import { TVButton } from "./TVButton";

export interface TVFavoriteButtonProps {
  item: BaseItemDto;
  disabled?: boolean;
  /**
   * For a screen whose usual first focus target is absent: the item page
   * hands it over when there is no Play button to hold it.
   */
  hasTVPreferredFocus?: boolean;
  refSetter?: (ref: ViewInstance | null) => void;
}

export const TVFavoriteButton: React.FC<TVFavoriteButtonProps> = ({
  item,
  disabled,
  hasTVPreferredFocus,
  refSetter,
}) => {
  const { isFavorite, toggleFavorite } = useFavorite(item);

  return (
    <TVButton
      onPress={toggleFavorite}
      variant='glass'
      square
      disabled={disabled}
      hasTVPreferredFocus={hasTVPreferredFocus}
      refSetter={refSetter}
    >
      <Ionicons
        name={isFavorite ? "heart" : "heart-outline"}
        size={scaleSize(28)}
        color='#FFFFFF'
      />
    </TVButton>
  );
};
