import { Ionicons } from "@expo/vector-icons";
import type { BaseItemPerson } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtomValue } from "jotai";
import React from "react";
import { Animated, Pressable, View, type ViewInstance } from "react-native";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { apiAtom } from "@/providers/JellyfinProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { scaleSize } from "@/utils/scaleSize";
import { useTVFocusAnimation } from "./hooks/useTVFocusAnimation";

export interface TVActorCardProps {
  person: Pick<BaseItemPerson, "Id" | "Name" | "Role" | "PrimaryImageTag">;
  onPress: () => void;
  hasTVPreferredFocus?: boolean;
}

export const TVActorCard = React.forwardRef<ViewInstance, TVActorCardProps>(
  ({ person, onPress, hasTVPreferredFocus }, ref) => {
    const typography = useScaledTVTypography();
    const { focused, handleFocus, handleBlur, animatedStyle } =
      useTVFocusAnimation();

    const api = useAtomValue(apiAtom);
    const photoSize = scaleSize(140);
    const imageUrl = getItemImageUrl(api, person, "primary", {
      width: photoSize,
      height: photoSize,
    });

    return (
      <Pressable
        ref={ref}
        onPress={onPress}
        onFocus={handleFocus}
        onBlur={handleBlur}
        hasTVPreferredFocus={hasTVPreferredFocus}
      >
        <Animated.View
          style={[
            animatedStyle,
            {
              alignItems: "center",
              width: scaleSize(160),
              shadowColor: Colors.white,
              shadowOffset: { width: 0, height: 0 },
              shadowOpacity: focused ? 0.5 : 0,
              shadowRadius: focused ? scaleSize(16) : 0,
            },
          ]}
        >
          <View
            style={{
              width: photoSize,
              height: photoSize,
              borderRadius: scaleSize(70),
              overflow: "hidden",
              backgroundColor: Colors.white10,
              marginBottom: scaleSize(14),
              borderWidth: scaleSize(2),
              borderColor: focused ? Colors.white : "transparent",
            }}
          >
            {imageUrl ? (
              <Image
                source={{ uri: imageUrl }}
                style={{ width: "100%", height: "100%" }}
                contentFit='cover'
              />
            ) : (
              <View
                style={{
                  flex: 1,
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                <Ionicons
                  name='person'
                  size={scaleSize(56)}
                  color='rgba(255,255,255,0.4)'
                />
              </View>
            )}
          </View>

          <Text
            style={{
              fontSize: typography.callout,
              fontWeight: "500",
              color: focused ? Colors.foreground : "rgba(255,255,255,0.9)",
              textAlign: "center",
              marginBottom: scaleSize(4),
            }}
            numberOfLines={2}
          >
            {person.Name}
          </Text>

          {person.Role && (
            <Text
              style={{
                fontSize: typography.callout,
                color: focused ? Colors.white80 : Colors.white50,
                textAlign: "center",
                fontWeight: "500",
              }}
              numberOfLines={2}
            >
              {person.Role}
            </Text>
          )}
        </Animated.View>
      </Pressable>
    );
  },
);
