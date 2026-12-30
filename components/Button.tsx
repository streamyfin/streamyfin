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
  Pressable,
  type StyleProp,
  Text,
  TouchableOpacity,
  View,
  type ViewStyle,
} from "react-native";
import { Colors } from "@/constants/Colors";
import { useHaptic } from "@/hooks/useHaptic";
import { scaleSize } from "@/utils/scaleSize";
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
          ? "bg-transparent border-2 border-accent"
          : "bg-transparent border-2 border-primary";
      case "red":
        return focused
          ? "bg-transparent border-2 border-danger-light"
          : "bg-transparent border-2 border-danger-dark";
      case "black":
        return focused
          ? "bg-transparent border-2 border-outline"
          : "bg-transparent border-2 border-surface";
      case "white":
        return "bg-transparent border-2 border-white";
      case "transparent":
        return focused
          ? "bg-transparent border-2 border-white/50"
          : "bg-transparent border-2 border-outline";
      default:
        return "";
    }
  } else {
    switch (color) {
      case "purple":
        return focused
          ? "bg-primary border-2 border-white"
          : "bg-primary border border-primary";
      case "red":
        return "bg-danger-dark";
      case "black":
        return "bg-surface";
      case "white":
        return focused
          ? "bg-white border-2 border-black/10"
          : "bg-white border border-black/10";
      case "transparent":
        return "bg-transparent";
      default:
        return "";
    }
  }
};

// On a color fill the text is white: `foreground` falls under 4.5:1 on red.
const SOLID_TEXT_CLASSES = {
  purple: "text-white",
  red: "text-white",
  black: "text-foreground",
  transparent: "text-foreground",
  white: "text-black",
} as const;

// Each side on its own, as NativeWind writes them: they win over borderColor.
const FOCUSED_BORDER = {
  borderTopColor: Colors.white,
  borderRightColor: Colors.white,
  borderBottomColor: Colors.white,
  borderLeftColor: Colors.white,
};

export interface ButtonProps
  extends React.ComponentProps<typeof TouchableOpacity> {
  onPress?: () => void;
  /** For callers only: NativeWind hands these classes over as `style`. */
  className?: string;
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

export const Button: React.FC<PropsWithChildren<ButtonProps>> = ({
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
    variant === "solid" ? SOLID_TEXT_CLASSES[color] : "text-foreground";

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
          shadowColor: Colors.white,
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
          <Loader
            testID='button-loader'
            color={
              variant === "solid" && (color === "purple" || color === "red")
                ? Colors.white
                : undefined
            }
          />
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
          ${textColorClass} font-bold text-base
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
