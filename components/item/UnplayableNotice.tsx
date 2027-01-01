import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useTranslation } from "react-i18next";
import { type StyleProp, type ViewStyle } from "react-native";
import { View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import { UnplayableNoticeColors } from "@/constants/Colors";
import { unplayableReasonKey } from "@/utils/jellyfin/media/isPlayableItem";
import { withClassName } from "@/utils/withClassName";

interface Props {
  item: BaseItemDto;
  style?: StyleProp<ViewStyle>;
}

/**
 * Stands in the Play button's place, at its height and shape, when the item
 * has nothing to play. Grey text there read as one more line of metadata, so
 * the missing button went unexplained.
 */
const BaseUnplayableNotice: React.FC<Props> = ({ item, style }) => {
  const { t } = useTranslation();

  return (
    <View
      accessible
      accessibilityRole='alert'
      className='flex flex-row items-center px-4 py-2 rounded-full'
      style={[
        {
          borderWidth: 1,
          borderColor: UnplayableNoticeColors.border,
          backgroundColor: UnplayableNoticeColors.background,
        },
        style,
      ]}
    >
      <Ionicons
        name='warning-outline'
        size={20}
        color={UnplayableNoticeColors.icon}
        style={{ marginRight: 8 }}
      />
      <Text className='flex-1 text-white font-semibold'>
        {t(unplayableReasonKey(item))}
      </Text>
    </View>
  );
};

export const UnplayableNotice = withClassName(BaseUnplayableNotice);
