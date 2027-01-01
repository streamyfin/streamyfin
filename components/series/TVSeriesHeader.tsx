import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtomValue } from "jotai";
import React, { useMemo } from "react";
import { View } from "react-native";
import { AwardsBadge } from "@/components/AwardsBadge";
import { Badge } from "@/components/Badge";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { GenreTags } from "@/components/GenreTags";
import { OverviewText } from "@/components/OverviewText";
import { Colors } from "@/constants/Colors";
import { TV_DETAIL_LOGO_HEIGHT } from "@/constants/TVDetailLayout";
import { getTVTitleOffset } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { apiAtom } from "@/providers/JellyfinProvider";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { scaleSize } from "@/utils/scaleSize";

interface TVSeriesHeaderProps {
  item: BaseItemDto;
}

export const TVSeriesHeader: React.FC<TVSeriesHeaderProps> = ({ item }) => {
  const typography = useScaledTVTypography();
  const api = useAtomValue(apiAtom);

  const logoUrl = useMemo(() => {
    if (!api || !item) return null;
    return getItemImageUrl(api, item, "logo", {
      height: scaleSize(TV_DETAIL_LOGO_HEIGHT),
    });
  }, [api, item]);

  const yearString = useMemo(() => {
    const startYear = item.StartDate
      ? new Date(item.StartDate).getFullYear()
      : item.ProductionYear;

    const endYear = item.EndDate ? new Date(item.EndDate).getFullYear() : null;

    if (startYear && endYear) {
      if (startYear === endYear) return String(startYear);
      return `${startYear} - ${endYear}`;
    }
    if (startYear) return String(startYear);
    return null;
  }, [item.StartDate, item.EndDate, item.ProductionYear]);

  return (
    <View>
      {/* Logo or Title */}
      {logoUrl ? (
        <Image
          source={{ uri: logoUrl }}
          style={{
            height: scaleSize(TV_DETAIL_LOGO_HEIGHT),
            width: "80%",
            marginBottom: scaleSize(24),
          }}
          contentFit='contain'
          contentPosition='top left'
        />
      ) : (
        <Text
          style={{
            fontSize: typography.display,
            fontWeight: "bold",
            color: "#FFFFFF",
            marginTop: getTVTitleOffset(typography),
            marginBottom: scaleSize(16),
          }}
          numberOfLines={2}
        >
          {item.Name}
        </Text>
      )}

      {/* Metadata badges row */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: scaleSize(12),
          marginBottom: scaleSize(20),
        }}
      >
        {yearString && (
          <Text style={{ color: "white", fontSize: typography.body }}>
            {yearString}
          </Text>
        )}
        {item.OfficialRating && (
          <Badge text={item.OfficialRating} variant='gray' />
        )}
        {item.CommunityRating != null && (
          <Badge
            text={item.CommunityRating.toFixed(1)}
            variant='gray'
            iconLeft={
              <Ionicons name='star' size={16} color={Colors.warningLight} />
            }
          />
        )}
        <AwardsBadge item={item} />
      </View>

      {/* Genres */}
      {item.Genres && item.Genres.length > 0 && (
        <View style={{ marginBottom: scaleSize(24) }}>
          <GenreTags genres={item.Genres} />
        </View>
      )}

      <OverviewText text={item.Overview} style={{ alignSelf: "flex-start" }} />
    </View>
  );
};
