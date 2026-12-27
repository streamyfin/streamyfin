import { Ionicons } from "@expo/vector-icons";
import { TouchableOpacity } from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";

/** The title of a section on the music start tab, which opens all of it when it can. */
export const MusicShelfTitle = ({
  title,
  onPress,
}: {
  title: string;
  onPress?: () => void;
}) => (
  <TouchableOpacity
    accessibilityRole={onPress ? "button" : "header"}
    accessibilityLabel={title}
    disabled={!onPress}
    onPress={onPress}
    className='flex-row items-center self-start px-4 mb-3'
  >
    <Text className='text-lg font-bold'>{title}</Text>
    {onPress && (
      <Ionicons
        name='chevron-forward'
        size={18}
        color={Colors.foregroundMuted}
        style={{ marginLeft: 4 }}
      />
    )}
  </TouchableOpacity>
);
