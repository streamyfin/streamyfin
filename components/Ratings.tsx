import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useMemo } from "react";
import { View } from "react-native-css/components";
import { useSeerr } from "@/hooks/useSeerr";
import type {
  MovieDetails,
  MovieResult,
  TvDetails,
  TvResult,
} from "@/utils/seerr/types";
import { MediaType } from "@/utils/seerr/types";
import { Badge } from "./Badge";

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
