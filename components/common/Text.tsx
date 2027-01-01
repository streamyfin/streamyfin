import { styled } from "nativewind";
import { Text as RNText, type TextProps } from "react-native";

/**
 * What `withClassName` does, without its layer around each element: Text has no
 * hook, so it can pick its own way. By the prop, not its value, as over there.
 */
export function Text(props: TextProps & { className?: string }) {
  if ("className" in props) return <StyledText {...props} />;

  const { style, ...otherProps } = props;
  return (
    <RNText
      allowFontScaling={false}
      style={[{ color: "white" }, style]}
      {...otherProps}
    />
  );
}

// The engine hands the classes over as `style` and drops the prop, so this
// comes back through Text once, on its bare side.
const StyledText = styled(Text, { className: "style" });
