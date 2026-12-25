import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { View, type ViewProps } from "react-native";
import { Colors, SeerrMediaBadgeColors } from "@/constants/Colors";
import { MediaType } from "@/utils/seerr/types";

const SeerrMediaIcon: React.FC<
  {
    mediaType?: "tv" | "movie";
    /** Drawn smaller, over a poster, so the poster shows. */
    small?: boolean;
  } & ViewProps
> = ({ mediaType, small = false, className, style, ...props }) => {
  const colors =
    mediaType === MediaType.MOVIE
      ? SeerrMediaBadgeColors.movie
      : SeerrMediaBadgeColors.tv;
  return (
    mediaType && (
      <View
        className={`${className} border rounded-full p-1`}
        style={[
          { backgroundColor: colors.background, borderColor: colors.border },
          style,
        ]}
        {...props}
      >
        {mediaType === MediaType.MOVIE ? (
          <MaterialCommunityIcons
            name='movie-open'
            size={small ? 12 : 16}
            color={Colors.foreground}
          />
        ) : (
          <Feather size={small ? 12 : 16} name='tv' color={Colors.foreground} />
        )}
      </View>
    )
  );
};

export default SeerrMediaIcon;
