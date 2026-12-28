import { MaterialCommunityIcons } from "@expo/vector-icons";
import { TouchableOpacity, View, type ViewProps } from "react-native";
import { Colors, SeerrStatusBadgeColors } from "@/constants/Colors";
import { seerrStatusBadge } from "@/utils/seerr/statusBadge";
import { MediaStatus } from "@/utils/seerr/types";

interface Props {
  mediaStatus?: MediaStatus;
  showRequestIcon: boolean;
  onPress?: () => void;
  /** Drawn smaller, over a poster, so the poster shows. */
  small?: boolean;
}

const SeerrStatusIcon: React.FC<Props & ViewProps> = ({
  mediaStatus,
  showRequestIcon,
  onPress,
  small = false,
  ...props
}) => {
  // Derived on each render: set from an effect, the badge was never cleared
  // when a title went back to having none.
  const badge = seerrStatusBadge(mediaStatus, showRequestIcon);

  return (
    badge && (
      <TouchableOpacity onPress={onPress} disabled={onPress === undefined}>
        <View
          {...props}
          className={`rounded-full ${small ? "h-5 w-5" : "h-6 w-6"} flex items-center justify-center`}
          // A season row lays its own background over the request "+". NativeWind
          // hands its className over as this style.
          style={[
            { backgroundColor: SeerrStatusBadgeColors[badge.tone] },
            props.style,
          ]}
        >
          <MaterialCommunityIcons
            name={badge.icon}
            size={small ? 14 : 18}
            color={Colors.foreground}
          />
        </View>
      </TouchableOpacity>
    )
  );
};

export default SeerrStatusIcon;
