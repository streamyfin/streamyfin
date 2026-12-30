// GenreTags.tsx
import { BlurView } from "expo-blur";
import type React from "react";
import {
  Platform,
  type StyleProp,
  StyleSheet,
  type TextStyle,
  type ViewProps,
} from "react-native";
import { View } from "react-native-css/components";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { withClassName } from "@/utils/withClassName";
import { GlassSurface } from "./common/GlassSurface";
import { Text } from "./common/Text";

interface TagProps {
  tags?: string[];
  textClass?: ViewProps["className"];
}

const BaseTag: React.FC<
  {
    text: string;
    textClass?: ViewProps["className"];
    textStyle?: StyleProp<TextStyle>;
  } & ViewProps
> = ({ text, textClass, textStyle, ...props }) => {
  // Hook must be called at the top level, before any conditional returns
  const typography = useScaledTVTypography();

  if (Platform.OS === "ios" && !Platform.isTV) {
    return (
      <View>
        <GlassSurface style={styles.glass}>
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
            }}
          >
            <Text>{text}</Text>
          </View>
        </GlassSurface>
      </View>
    );
  }

  // TV-specific styling with blur background
  if (Platform.isTV) {
    return (
      <BlurView
        intensity={10}
        tint='light'
        style={{
          borderRadius: 8,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            paddingHorizontal: 16,
            paddingVertical: 10,
            backgroundColor: Colors.black30,
          }}
        >
          <Text
            style={{ fontSize: typography.callout, color: Colors.foreground }}
          >
            {text}
          </Text>
        </View>
      </BlurView>
    );
  }

  return (
    <View className='bg-surface-raised rounded-full px-2 py-1' {...props}>
      <Text className={textClass} style={textStyle}>
        {text}
      </Text>
    </View>
  );
};

export const Tag = withClassName(BaseTag);

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
    borderRadius: 50,
  },
  glass: {
    borderRadius: 50,
  },
});

export const Tags: React.FC<
  TagProps & { tagProps?: ViewProps } & ViewProps
> = ({ tags, textClass = "text-xs", tagProps, ...props }) => {
  if (!tags || tags.length === 0) return null;

  return (
    <View
      className='flex flex-row flex-wrap'
      style={{ gap: Platform.isTV ? 12 : 4 }}
      {...props}
    >
      {tags.map((tag, idx) => (
        <View key={idx}>
          <Tag key={idx} textClass={textClass} text={tag} {...tagProps} />
        </View>
      ))}
    </View>
  );
};

export const GenreTags: React.FC<{ genres?: string[] }> = ({ genres }) => {
  return (
    <View className='mt-2'>
      <Tags tags={genres} />
    </View>
  );
};
