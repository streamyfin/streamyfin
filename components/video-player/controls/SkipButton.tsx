import type React from "react";
import { type ViewProps } from "react-native";
import { TouchableOpacity, View } from "react-native-css/components";
import { Text } from "@/components/common/Text";

interface SkipButtonProps extends ViewProps {
  onPress: () => void;
  showButton: boolean;
  buttonText: string;
}

const SkipButton: React.FC<SkipButtonProps> = ({
  onPress,
  showButton,
  buttonText,
  ...props
}) => {
  return (
    <View className={showButton ? "flex" : "hidden"} {...props}>
      <TouchableOpacity
        onPress={onPress}
        className='bg-black/60 rounded-md px-3 py-2 border border-neutral-900'
      >
        <Text className='text-sm font-bold'>{buttonText}</Text>
      </TouchableOpacity>
    </View>
  );
};

export default SkipButton;
