import type React from "react";
import {
  type PropsWithChildren,
  type ReactNode,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Easing,
  Platform,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  Pressable,
  Text,
  TouchableOpacity,
  View,
} from "react-native-css/components";
import { useHaptic } from "@/hooks/useHaptic";
import { scaleSize } from "@/utils/scaleSize";
import { withClassName } from "@/utils/withClassName";
import { Loader } from "./Loader";

const getColorClasses = (
  color: "purple" | "red" | "black" | "transparent" | "white",
  variant: "solid" | "border",
  focused: boolean,
): string => {
  if (variant === "border") {
    switch (color) {
      case "purple":
        return focused
          ? "bg-transparent border-2 border-purple-400"
          : "bg-transparent border-2 border-purple-600";
      case "red":
        return focused
          ? "bg-transparent border-2 border-red-400"
          : "bg-transparent border-2 border-red-600";
      case "black":
        return focused
          ? "bg-transparent border-2 border-neutral-700"
          : "bg-transparent border-2 border-neutral-900";
      case "white":
        return focused
          ? "bg-transparent border-2 border-gray-100"
          : "bg-transparent border-2 border-white";
      case "transparent":
        return focused
          ? "bg-transparent border-2 border-gray-400"
          : "bg-transparent border-2 border-gray-600";
      default:
        return "";
    }
  } else {
    switch (color) {
      case "purple":
        return focused
          ? "bg-purple-600 border-2 border-white"
          : "bg-purple-600 border border-purple-600";
      case "red":
        return "bg-red-600";
      case "black":
        return "bg-neutral-900";
      case "white":
        return focused
          ? "bg-gray-100 border-2 border-gray-300"
          : "bg-white border border-gray-200";
      case "transparent":
        return "bg-transparent";
      default:
        return "";
    }
  }
};

// Each side on its own: they win over the border color of the caller, however it
// is written.
const FOCUSED_BORDER = {
  borderTopColor: "#FFFFFF",
  borderRightColor: "#FFFFFF",
  borderBottomColor: "#FFFFFF",
  borderLeftColor: "#FFFFFF",
};

export interface ButtonProps
  extends React.ComponentProps<typeof TouchableOpacity> {
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  textClassName?: string;
  disabled?: boolean;
  children?: string | ReactNode;
  loading?: boolean;
  color?: "purple" | "red" | "black" | "transparent" | "white";
  variant?: "solid" | "border";
  iconRight?: ReactNode;
  iconLeft?: ReactNode;
  justify?: "center" | "between";
}

const BaseButton: React.FC<PropsWithChildren<ButtonProps>> = ({
  onPress,
  textClassName = "",
  disabled = false,
  loading = false,
  color = "purple",
  variant = "solid",
  iconRight,
  iconLeft,
  children,
  justify = "center",
  ...props
}) => {
  const [focused, setFocused] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const animateTo = (v: number) =>
    Animated.timing(scale, {
      toValue: v,
      duration: 130,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();

  const colorClasses = getColorClasses(color, variant, focused);
  const inactive = loading || disabled;

  const lightHapticFeedback = useHaptic("light");

  const textColorClass =
    color === "white" && variant === "solid" ? "text-black" : "text-white";

  return Platform.isTV ? (
    <Pressable
      testID={props.testID}
      className='w-full'
      // Dimmed with a press guard, never `disabled`: see docs/conventions/tv.md.
      onPress={() => {
        if (!inactive) onPress?.();
      }}
      accessibilityState={
        Platform.OS === "ios" ? { disabled: inactive } : undefined
      }
      onFocus={() => {
        setFocused(true);
        animateTo(1.03);
      }}
      onBlur={() => {
        setFocused(false);
        animateTo(1);
      }}
    >
      <Animated.View
        style={{
          transform: [{ scale }],
          shadowColor: "#ffffff",
          shadowOffset: { width: 0, height: 0 },
          shadowOpacity: focused ? 0.5 : 0,
          shadowRadius: focused ? scaleSize(10) : 0,
          elevation: focused ? 12 : 0, // Android glow
        }}
      >
        <View
          style={[
            {
              borderRadius: scaleSize(16),
              paddingVertical: scaleSize(14),
              alignItems: "center",
              justifyContent: "center",
            },
            props.style,
            // Over the caller's own border, which would hide the focus.
            focused && props.style ? FOCUSED_BORDER : undefined,
          ]}
          className={`${colorClasses} ${inactive ? "opacity-50" : ""}`}
        >
          <Text
            style={{
              fontSize: scaleSize(20),
              fontWeight: "bold",
            }}
            className={textColorClass}
          >
            {children}
          </Text>
        </View>
      </Animated.View>
    </Pressable>
  ) : (
    <TouchableOpacity
      className={`
        p-3 rounded-xl items-center justify-center
        ${inactive && "opacity-50"}
        ${colorClasses}
      `}
      onPress={() => {
        if (!inactive && onPress) {
          onPress();
          lightHapticFeedback();
        }
      }}
      disabled={inactive}
      {...props}
    >
      {loading ? (
        <View className='p-0.5'>
          <Loader />
        </View>
      ) : (
        // Styles rather than classes: the row carried both justify classes, and
        // which one won differed between builds. Centered, the icon and its
        // label are one block: the placeholders only keep a "between" label
        // clear of the edges, and centered they pushed it off its middle.
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: justify === "between" ? "space-between" : "center",
            width: "100%",
          }}
        >
          {iconLeft ?? (justify === "between" && <View className='w-4' />)}
          <Text
            className={`
          ${disabled ? "text-gray-300" : textColorClass} font-bold text-base
          ${textClassName}
          ${iconRight ? "mr-2" : ""}
          ${iconLeft ? "ml-2" : ""}
        `}
          >
            {children}
          </Text>
          {iconRight ?? (justify === "between" && <View className='w-4' />)}
        </View>
      )}
    </TouchableOpacity>
  );
};

export const Button = withClassName(BaseButton);
