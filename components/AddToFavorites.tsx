import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { FC } from "react";
import { useTranslation } from "react-i18next";
import { View, type ViewProps } from "react-native";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { RoundButton } from "@/components/RoundButton";
import { Colors } from "@/constants/Colors";
import { useFavorite } from "@/hooks/useFavorite";

interface Props extends ViewProps {
  item: BaseItemDto;
}

export const AddToFavorites: FC<Props> = ({ item, ...props }) => {
  const { isFavorite, toggleFavorite } = useFavorite(item);
  const { t } = useTranslation();

  return (
    <View {...props}>
      <RoundButton
        size='large'
        onPress={toggleFavorite}
        accessibilityRole='button'
        accessibilityLabel={t(
          isFavorite
            ? "music.track_options.remove_from_favorites"
            : "music.track_options.add_to_favorites",
        )}
        accessibilityState={{ selected: !!isFavorite }}
      >
        <HeaderIcon
          name={isFavorite ? "favorited" : "favorite"}
          tintColor={isFavorite ? Colors.primary : Colors.foreground}
        />
      </RoundButton>
    </View>
  );
};
