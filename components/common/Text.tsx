import { Platform, Text as RNText, type TextProps } from "react-native";
import { withClassName } from "@/utils/withClassName";

function BaseText(props: TextProps) {
  const { style, ...otherProps } = props;
  if (Platform.isTV)
    return (
      <RNText
        allowFontScaling={false}
        style={[{ color: "white" }, style]}
        {...otherProps}
      />
    );

  return (
    <RNText
      allowFontScaling={false}
      style={[{ color: "white" }, style]}
      {...otherProps}
    />
  );
}

export const Text = withClassName(BaseText);
