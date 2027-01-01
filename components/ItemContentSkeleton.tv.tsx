import React from "react";
import { useWindowDimensions, View } from "react-native";
import { Colors } from "@/constants/Colors";
import {
  TV_DETAIL_OVERVIEW_MAX_WIDTH_RATIO,
  TV_DETAIL_POSTER_WIDTH_RATIO,
} from "@/constants/TVDetailLayout";
import { getTVDetailSidePadding, getTVDetailTop } from "@/constants/TVSizes";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { scaleSize } from "@/utils/scaleSize";

export const ItemContentSkeletonTV: React.FC = () => {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  return (
    <View
      style={{
        flex: 1,
        flexDirection: "row",
        paddingTop: getTVDetailTop(insets.top, windowWidth, windowHeight),
        paddingHorizontal: getTVDetailSidePadding(insets.left),
      }}
    >
      {/* Left side - Content placeholders */}
      <View style={{ flex: 1 }}>
        {/* Logo placeholder */}
        <View
          style={{
            height: scaleSize(150),
            width: "80%",
            backgroundColor: Colors.surface,
            borderRadius: scaleSize(8),
            marginBottom: scaleSize(24),
          }}
        />

        {/* Metadata badges row */}
        <View
          style={{
            flexDirection: "row",
            gap: scaleSize(12),
            marginBottom: scaleSize(20),
          }}
        >
          <View
            style={{
              height: scaleSize(24),
              width: scaleSize(60),
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(4),
            }}
          />
          <View
            style={{
              height: scaleSize(24),
              width: scaleSize(80),
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(4),
            }}
          />
          <View
            style={{
              height: scaleSize(24),
              width: scaleSize(50),
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(4),
            }}
          />
        </View>

        {/* Genres placeholder */}
        <View
          style={{
            flexDirection: "row",
            gap: scaleSize(8),
            marginBottom: scaleSize(24),
          }}
        >
          <View
            style={{
              height: scaleSize(28),
              width: scaleSize(80),
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(14),
            }}
          />
          <View
            style={{
              height: scaleSize(28),
              width: scaleSize(100),
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(14),
            }}
          />
          <View
            style={{
              height: scaleSize(28),
              width: scaleSize(70),
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(14),
            }}
          />
        </View>

        {/* Overview placeholder - the real layout renders the overview above
            the action row, so keep the same order here to avoid a shift on load */}
        <View
          style={{
            maxWidth: windowWidth * TV_DETAIL_OVERVIEW_MAX_WIDTH_RATIO,
            marginBottom: scaleSize(24),
          }}
        >
          <View
            style={{
              height: scaleSize(18),
              width: "100%",
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(4),
              marginBottom: scaleSize(8),
            }}
          />
          <View
            style={{
              height: scaleSize(18),
              width: "90%",
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(4),
              marginBottom: scaleSize(8),
            }}
          />
          <View
            style={{
              height: scaleSize(18),
              width: "75%",
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(4),
            }}
          />
        </View>

        {/* Action buttons placeholder - Play + favorite, matching the real
            layout's action row that sits below the overview */}
        <View
          style={{
            flexDirection: "row",
            gap: scaleSize(16),
          }}
        >
          <View
            style={{
              height: scaleSize(56),
              width: scaleSize(180),
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(12),
            }}
          />
          <View
            style={{
              height: scaleSize(56),
              width: scaleSize(56),
              backgroundColor: Colors.surface,
              borderRadius: scaleSize(12),
            }}
          />
        </View>
      </View>

      {/* Right side - Poster placeholder */}
      <View
        style={{
          width: windowWidth * TV_DETAIL_POSTER_WIDTH_RATIO,
          marginLeft: scaleSize(50),
        }}
      >
        <View
          style={{
            aspectRatio: 2 / 3,
            borderRadius: scaleSize(16),
            backgroundColor: Colors.surface,
          }}
        />
      </View>
    </View>
  );
};
