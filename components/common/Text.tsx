import { Text as RNText, type TextProps } from "react-native";
import { Colors } from "@/constants/Colors";
export function Text(props: TextProps) {
  const { style, ...otherProps } = props;
  return (
    <RNText
      allowFontScaling={false}
      style={[{ color: Colors.foreground }, style]}
      {...otherProps}
    />
  );
}
