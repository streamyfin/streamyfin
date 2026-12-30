import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useMemo } from "react";
import { type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { Colors } from "@/constants/Colors";
import { useSeerr } from "@/hooks/useSeerr";
import type {
  MovieDetails,
  MovieResult,
  TvDetails,
  TvResult,
} from "@/utils/seerr/types";
import { MediaType } from "@/utils/seerr/types";
import { withClassName } from "@/utils/withClassName";
import { AwardsBadge } from "./AwardsBadge";
import { Badge } from "./Badge";
import { BadgeRow } from "./BadgeRow";

interface Props extends ViewProps {
  item?: BaseItemDto | null;
}

const BaseRatings: React.FC<Props> = ({ item, ...props }) => {
  if (!item) return null;
  return (
    <BadgeRow {...props}>
      {item.OfficialRating && (
        <Badge text={item.OfficialRating} variant='gray' />
      )}
      {item.CommunityRating && (
        <Badge
          text={item.CommunityRating.toFixed(1)}
          variant='gray'
          iconLeft={
            <Ionicons name='star' size={14} color={Colors.warningLight} />
          }
        />
      )}
      {item.CriticRating && (
        <Badge
          text={item.CriticRating}
          variant='gray'
          iconLeft={
            <Image
              source={
                item.CriticRating < 60
                  ? require("@/assets/images/rt_rotten.svg")
                  : require("@/assets/images/rt_fresh.svg")
              }
              style={{
                width: 14,
                height: 14,
              }}
            />
          }
        />
      )}
      <AwardsBadge item={item} />
    </BadgeRow>
  );
};

export const Ratings = withClassName(BaseRatings);

export const SeerrRatings: React.FC<{
  result: MovieResult | TvResult | TvDetails | MovieDetails;
}> = ({ result }) => {
  const { seerrApi, getMediaType } = useSeerr();

  const mediaType = useMemo(() => getMediaType(result), [result, getMediaType]);

  const { data, isLoading } = useQuery({
    queryKey: ["seerr", result.id, mediaType, "ratings"],
    queryFn: async () => {
      return mediaType === MediaType.MOVIE
        ? seerrApi?.movieRatings(result.id)
        : seerrApi?.tvRatings(result.id);
    },
    staleTime: (5).minutesToMilliseconds(),
    retry: false,
    enabled: !!seerrApi,
  });

  return (
    (isLoading ||
      !!result.voteCount ||
      (data?.criticsRating && !!data?.criticsScore) ||
      (data?.audienceRating && !!data?.audienceScore)) && (
      <View className='flex flex-row flex-wrap gap-x-1'>
        {data?.criticsRating && !!data?.criticsScore && (
          <Badge
            text={`${data.criticsScore}%`}
            variant='gray'
            iconLeft={
              <Image
                source={
                  data?.criticsRating === "Rotten"
                    ? require("@/assets/images/rt_rotten.svg")
                    : require("@/assets/images/rt_fresh.svg")
                }
                style={{
                  width: 14,
                  height: 14,
                  marginRight: 4,
                }}
              />
            }
          />
        )}
        {data?.audienceRating && !!data?.audienceScore && (
          <Badge
            text={`${data.audienceScore}%`}
            variant='gray'
            iconLeft={
              <Image
                source={
                  data?.audienceRating === "Spilled"
                    ? require("@/assets/images/rt_aud_rotten.svg")
                    : require("@/assets/images/rt_aud_fresh.svg")
                }
                style={{
                  width: 14,
                  height: 14,
                  marginRight: 4,
                }}
              />
            }
          />
        )}
        {!!result.voteCount && result.voteAverage !== undefined && (
          <Badge
            text={`${Math.round(result.voteAverage * 10)}%`}
            variant='gray'
            iconLeft={
              <Image
                source={require("@/assets/images/tmdb_logo.svg")}
                // The logo is wider than tall: cover, the default, cut it.
                contentFit='contain'
                style={{
                  width: 14,
                  height: 14,
                  marginRight: 4,
                }}
              />
            }
          />
        )}
      </View>
    )
  );
};
