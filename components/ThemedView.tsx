import { type ColorValue, View, type ViewProps } from "react-native";

export type ThemedViewProps = ViewProps & {
  lightColor?: ColorValue;
  darkColor?: ColorValue;
};

export function ThemedView({
  style,
  lightColor,
  darkColor,
  ...otherProps
}: ThemedViewProps) {
  return <View style={[{ backgroundColor: "black" }, style]} {...otherProps} />;
}
