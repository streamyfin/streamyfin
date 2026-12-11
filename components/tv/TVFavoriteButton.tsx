import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import React from "react";
import { useTranslation } from "react-i18next";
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
}

export const TVFavoriteButton: React.FC<TVFavoriteButtonProps> = ({
  item,
  disabled,
  hasTVPreferredFocus,
}) => {
  const { isFavorite, toggleFavorite } = useFavorite(item);
  const { t } = useTranslation();

  return (
    <TVButton
      onPress={toggleFavorite}
      variant='glass'
      square
      disabled={disabled}
      hasTVPreferredFocus={hasTVPreferredFocus}
      accessibilityLabel={
        isFavorite
          ? t("music.track_options.remove_from_favorites")
          : t("music.track_options.add_to_favorites")
      }
    >
      <Ionicons
        name={isFavorite ? "heart" : "heart-outline"}
        size={scaleSize(28)}
        color='#FFFFFF'
      />
    </TVButton>
  );
};
